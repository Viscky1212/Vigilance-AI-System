"""
Surveillance backend
- Person detector: OpenCV + YOLOv8n reads MJPEG stream
  → on person detected: start recording + save face snapshot
  → auto-stop recording 10s after last person seen
- WebSocket: broadcasts OBJECT events to dashboard
- Kafka bridge (optional, falls back gracefully)
- REST: recordings list/serve, snapshots list/serve
"""

import asyncio
import json
import logging
import os
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import cv2
import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

VIDEO_DIR    = Path("/Users/apple/project/fight_detection_system/vedio")
SNAPSHOT_DIR = Path("/Users/apple/project/fight_detection_system/suspected_image")
VIDEO_DIR.mkdir(parents=True, exist_ok=True)
SNAPSHOT_DIR.mkdir(parents=True, exist_ok=True)

KAFKA_BROKERS        = os.getenv("KAFKA_BROKERS", "localhost:9092").split(",")
DETECTION_TOPIC      = os.getenv("OUTPUT_TOPIC", "detection.events")
CAMERA_STREAM_URL    = os.getenv("CAMERA_STREAM_URL", "http://10.144.20.43:8080/video")
CAMERA_ID            = os.getenv("CAMERA_ID", "cam-001")
PERSON_CONF          = float(os.getenv("PERSON_CONF_THRESHOLD", "0.45"))
SNAPSHOT_COOLDOWN_S  = float(os.getenv("SNAPSHOT_COOLDOWN_S", "5.0"))   # min gap between face saves
DETECTOR_SKIP        = int(os.getenv("DETECTOR_SKIP_FRAMES", "5"))       # run YOLO every N frames
REC_MAX_S            = float(os.getenv("REC_MAX_S", "60.0"))             # hard clip length in seconds
REC_IDLE_STOP_S      = float(os.getenv("REC_IDLE_STOP_S", "10.0"))       # stop early if no person for N sec

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("surveillance")

app = FastAPI(title="Surveillance Backend", version="1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

# ── asyncio loop ref ──────────────────────────────────────────────────────────
_loop: asyncio.AbstractEventLoop | None = None

# ── WebSocket hub ─────────────────────────────────────────────────────────────
_clients: set[WebSocket] = set()


async def _broadcast(msg: str) -> None:
    dead: set[WebSocket] = set()
    for ws in _clients:
        try:
            await ws.send_text(msg)
        except Exception:
            dead.add(ws)
    _clients.difference_update(dead)


def _broadcast_from_thread(msg: str) -> None:
    if _loop and not _loop.is_closed():
        asyncio.run_coroutine_threadsafe(_broadcast(msg), _loop)


@app.websocket("/ws/detections")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    _clients.add(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        _clients.discard(ws)


# ── Kafka bridge (optional) ───────────────────────────────────────────────────
async def _kafka_bridge() -> None:
    loop = asyncio.get_event_loop()
    try:
        from kafka import KafkaConsumer  # noqa
        consumer = await loop.run_in_executor(None, lambda: KafkaConsumer(
            DETECTION_TOPIC, bootstrap_servers=KAFKA_BROKERS,
            group_id="dashboard-ws-bridge",
            value_deserializer=lambda m: json.loads(m.decode()),
            auto_offset_reset="latest", enable_auto_commit=True, consumer_timeout_ms=200,
        ))
        log.info("Kafka bridge connected to %s", DETECTION_TOPIC)
        while True:
            records = await loop.run_in_executor(None, lambda: consumer.poll(timeout_ms=300))
            for msgs in records.values():
                for msg in msgs:
                    await _broadcast(json.dumps(msg.value))
            await asyncio.sleep(0.05)
    except Exception as exc:
        log.warning("Kafka bridge unavailable (%s) — built-in detector only", exc)


# ── Recording registry ────────────────────────────────────────────────────────
_rec_threads:   dict[str, threading.Thread] = {}
_rec_stop:      dict[str, threading.Event]  = {}
_rec_max_timer: dict[str, threading.Timer]  = {}   # 60s hard-cap timer
_rec_idle_timer: dict[str, threading.Timer] = {}   # idle-stop timer
_last_person_ts: dict[str, float]           = {}   # last detection time per camera


def _record_camera(camera_id: str, stream_url: str, dest: Path, stop_ev: threading.Event) -> None:
    cap = cv2.VideoCapture(stream_url)
    if not cap.isOpened():
        log.error("Cannot open stream %s for camera %s", stream_url, camera_id)
        return
    fps    = cap.get(cv2.CAP_PROP_FPS) or 10.0
    width  = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))  or 640
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 360
    writer = cv2.VideoWriter(str(dest), cv2.VideoWriter_fourcc(*"avc1"), fps, (width, height))
    log.info("Recording started  camera=%s  %dx%d@%.0ffps  →  %s", camera_id, width, height, fps, dest.name)
    frames = 0
    while not stop_ev.is_set():
        ret, frame = cap.read()
        if not ret:
            log.warning("Stream read failed camera=%s", camera_id)
            break
        writer.write(frame)
        frames += 1
    cap.release()
    writer.release()
    kb = dest.stat().st_size / 1024 if dest.exists() else 0
    log.info("Recording saved  camera=%s  %d frames  %.0f KB  →  %s", camera_id, frames, kb, dest.name)


def _cancel_timers(camera_id: str) -> None:
    for store in (_rec_max_timer, _rec_idle_timer):
        t = store.pop(camera_id, None)
        if t:
            t.cancel()


def _stop_recording_now(camera_id: str) -> None:
    _cancel_timers(camera_id)
    ev = _rec_stop.pop(camera_id, None)
    if ev:
        ev.set()
    _rec_threads.pop(camera_id, None)


def _start_clip(camera_id: str) -> None:
    """Start a new 60-second recording clip."""
    ts      = datetime.now().strftime("%Y%m%d_%H%M%S")
    fname   = f"PERSON_{camera_id}_{ts}_{uuid.uuid4().hex[:8]}.mp4"
    dest    = VIDEO_DIR / fname
    stop_ev = threading.Event()
    _rec_stop[camera_id]   = stop_ev
    t = threading.Thread(target=_record_camera, args=(camera_id, CAMERA_STREAM_URL, dest, stop_ev), daemon=True)
    _rec_threads[camera_id] = t
    t.start()

    # Hard 60s cap — when it fires, save clip and restart if person still present
    def _on_max():
        _rec_stop.pop(camera_id, None) and stop_ev.set()
        _rec_threads.pop(camera_id, None)
        _rec_max_timer.pop(camera_id, None)
        _rec_idle_timer.pop(camera_id, None)
        log.info("60s clip done  camera=%s", camera_id)
        # If a person was detected in the last 3 s, start the next clip immediately
        if time.time() - _last_person_ts.get(camera_id, 0) <= 3.0:
            log.info("Person still present — starting next clip  camera=%s", camera_id)
            _start_clip(camera_id)

    max_t = threading.Timer(REC_MAX_S, _on_max)
    _rec_max_timer[camera_id] = max_t
    max_t.start()


def _auto_start_recording(camera_id: str) -> None:
    """Called on every person detection — starts clip if none running."""
    if camera_id in _rec_threads and _rec_threads[camera_id].is_alive():
        return
    _start_clip(camera_id)


def _reset_idle_timer(camera_id: str) -> None:
    """Extend the idle-stop deadline. Stops clip early if no person for REC_IDLE_STOP_S."""
    old = _rec_idle_timer.pop(camera_id, None)
    if old:
        old.cancel()

    def _on_idle():
        log.info("No person for %.0fs — stopping early  camera=%s", REC_IDLE_STOP_S, camera_id)
        _stop_recording_now(camera_id)

    t = threading.Timer(REC_IDLE_STOP_S, _on_idle)
    _rec_idle_timer[camera_id] = t
    t.start()


def _save_face_snapshot(frame, persons: list, camera_id: str) -> str | None:
    """
    Detect face with Haar cascade. Fall back to top-40% of person bbox.
    Save cropped face to SNAPSHOT_DIR. Returns filename or None.
    """
    face_cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    gray  = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    faces = face_cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=(30, 30))

    if len(faces) > 0:
        x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
        pad = int(max(w, h) * 0.3)
        x1, y1 = max(0, x - pad), max(0, y - pad)
        x2, y2 = min(frame.shape[1], x + w + pad), min(frame.shape[0], y + h + pad)
        crop = frame[y1:y2, x1:x2]
    else:
        # No face detected — crop upper 45% of the tallest person bbox (head area)
        best = max(persons, key=lambda p: p["height"])
        x1 = max(0, int(best["x"]))
        y1 = max(0, int(best["y"]))
        x2 = min(frame.shape[1], int(best["x"] + best["width"]))
        y2 = min(frame.shape[0], int(best["y"] + best["height"] * 0.45))
        crop = frame[y1:y2, x1:x2]

    if crop.size == 0:
        return None

    ts    = datetime.now().strftime("%Y%m%d_%H%M%S")
    fname = f"FACE_{camera_id}_{ts}_{uuid.uuid4().hex[:8]}.jpg"
    cv2.imwrite(str(SNAPSHOT_DIR / fname), crop, [cv2.IMWRITE_JPEG_QUALITY, 92])
    log.info("Face snapshot saved  %s", fname)
    return fname


# ── Built-in camera person detector ──────────────────────────────────────────
def _camera_person_detector() -> None:
    try:
        from ultralytics import YOLO  # noqa
        model = YOLO("yolov8n.pt")
        log.info("Person detector ready  stream=%s", CAMERA_STREAM_URL)
    except Exception as exc:
        log.error("Cannot load YOLOv8: %s", exc)
        return

    frame_count      = 0
    last_snapshot_ts = 0.0

    while True:
        cap = cv2.VideoCapture(CAMERA_STREAM_URL)
        if not cap.isOpened():
            log.warning("Cannot open stream %s — retrying in 5s", CAMERA_STREAM_URL)
            time.sleep(5)
            continue

        log.info("Person detector: stream opened")
        try:
            while True:
                ret, frame = cap.read()
                if not ret:
                    log.warning("Stream lost — reconnecting…")
                    break

                frame_count += 1
                if frame_count % DETECTOR_SKIP != 0:
                    continue

                results = model(frame, verbose=False, conf=PERSON_CONF, classes=[0])
                persons = []
                for r in results:
                    for box in r.boxes:
                        c = box.xyxy[0].tolist()
                        persons.append({
                            "x": c[0], "y": c[1],
                            "width": c[2] - c[0], "height": c[3] - c[1],
                            "label": "person", "score": float(box.conf),
                        })

                if not persons:
                    continue

                # ── 1. Start / extend recording ───────────────────────────
                _last_person_ts[CAMERA_ID] = time.time()
                _auto_start_recording(CAMERA_ID)
                _reset_idle_timer(CAMERA_ID)

                # ── 2. Save face snapshot (throttled) ─────────────────────
                now = time.time()
                if now - last_snapshot_ts >= SNAPSHOT_COOLDOWN_S:
                    last_snapshot_ts = now
                    _save_face_snapshot(frame, persons, CAMERA_ID)

                # ── 3. Broadcast OBJECT event to dashboard ─────────────────
                event = {
                    "id":           str(uuid.uuid4()),
                    "cameraId":     CAMERA_ID,
                    "incidentType": "OBJECT",
                    "confidence":   round(max(p["score"] for p in persons), 4),
                    "capturedAt":   datetime.now(timezone.utc).isoformat(),
                    "boundingBoxes": persons,
                }
                log.info("PERSON  camera=%s  count=%d  conf=%.3f", CAMERA_ID, len(persons), event["confidence"])
                _broadcast_from_thread(json.dumps(event))

        finally:
            cap.release()

        time.sleep(2)


# ── Startup ───────────────────────────────────────────────────────────────────
@app.on_event("startup")
async def _startup() -> None:
    global _loop
    _loop = asyncio.get_event_loop()
    asyncio.create_task(_kafka_bridge())
    threading.Thread(target=_camera_person_detector, daemon=True, name="person-detector").start()
    log.info("Person detector thread started")


# ── Health ────────────────────────────────────────────────────────────────────
@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "videoDir": str(VIDEO_DIR),
        "snapshotDir": str(SNAPSHOT_DIR),
        "activeRecordings": list(_rec_threads.keys()),
        "cameraStreamUrl": CAMERA_STREAM_URL,
        "cameraId": CAMERA_ID,
    }


# ── Manual recording endpoints ────────────────────────────────────────────────
class StartBody(BaseModel):
    cameraId:     str
    streamUrl:    str
    incidentType: str = "OBJECT"
    incidentId:   str


class StopBody(BaseModel):
    cameraId: str


@app.post("/api/record/start")
def start_recording(body: StartBody) -> dict:
    cid = body.cameraId
    if cid in _rec_threads and _rec_threads[cid].is_alive():
        return {"status": "already_recording"}
    ts    = datetime.now().strftime("%Y%m%d_%H%M%S")
    fname = f"{body.incidentType}_{cid}_{ts}_{body.incidentId}.mp4"
    dest  = VIDEO_DIR / fname
    stop_ev = threading.Event()
    _rec_stop[cid] = stop_ev
    t = threading.Thread(target=_record_camera, args=(cid, body.streamUrl, dest, stop_ev), daemon=True)
    _rec_threads[cid] = t
    t.start()
    return {"status": "started", "filename": fname}


@app.post("/api/record/stop")
def stop_recording(body: StopBody) -> dict:
    _stop_recording_now(body.cameraId)
    return {"status": "stopped", "cameraId": body.cameraId}


# ── Recordings ────────────────────────────────────────────────────────────────
@app.get("/api/recordings")
def list_recordings() -> list:
    files = [*VIDEO_DIR.glob("*.mp4"), *VIDEO_DIR.glob("*.webm")]
    return [
        {
            "filename":     f.name,
            "size":         f.stat().st_size,
            "savedAt":      datetime.fromtimestamp(f.stat().st_mtime).isoformat(),
            "incidentType": f.name.split("_")[0],
            "cameraId":     f.name.split("_")[1] if "_" in f.name else "",
        }
        for f in sorted(files, key=lambda x: x.stat().st_mtime, reverse=True)
    ]


@app.get("/api/recordings/{filename}")
def serve_recording(filename: str) -> FileResponse:
    p = VIDEO_DIR / filename
    if not p.exists():
        raise HTTPException(404, "Recording not found")
    return FileResponse(p, media_type="video/mp4" if filename.endswith(".mp4") else "video/webm", filename=filename)


# ── Snapshots ─────────────────────────────────────────────────────────────────
@app.post("/api/snapshots", status_code=201)
async def save_snapshot(
    file: UploadFile = File(...),
    cameraId: str = Form(...),
    incidentType: str = Form(...),
    incidentId: str = Form(...),
    confidence: str = Form("0"),
) -> dict:
    ts    = datetime.now().strftime("%Y%m%d_%H%M%S")
    fname = f"{incidentType}_{cameraId}_{ts}_{incidentId}.jpg"
    data  = await file.read()
    (SNAPSHOT_DIR / fname).write_bytes(data)
    log.info("Snapshot saved  %s  (%.0f KB)", fname, len(data) / 1024)
    return {"filename": fname, "size": len(data)}


@app.get("/api/snapshots")
def list_snapshots() -> list:
    files = [*SNAPSHOT_DIR.glob("*.jpg"), *SNAPSHOT_DIR.glob("*.png")]
    return [
        {
            "filename":     f.name,
            "size":         f.stat().st_size,
            "savedAt":      datetime.fromtimestamp(f.stat().st_mtime).isoformat(),
            "incidentType": f.name.split("_")[0],
            "cameraId":     f.name.split("_")[1] if "_" in f.name else "",
        }
        for f in sorted(files, key=lambda x: x.stat().st_mtime, reverse=True)
    ]


@app.get("/api/snapshots/{filename}")
def serve_snapshot(filename: str) -> FileResponse:
    p = SNAPSHOT_DIR / filename
    if not p.exists():
        raise HTTPException(404, "Snapshot not found")
    return FileResponse(p)


if __name__ == "__main__":
    uvicorn.run("server:app", host="0.0.0.0", port=8000, reload=False)
