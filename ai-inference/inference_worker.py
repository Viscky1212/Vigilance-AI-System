"""
AI Inference Worker
Consumes raw frames from Kafka, runs YOLOv8 + SlowFast inference,
publishes detection events back to Kafka.
"""

import json
import os
import logging
import time
import cv2
import numpy as np
from collections import deque
from datetime import datetime, timezone
from kafka import KafkaConsumer, KafkaProducer
from ultralytics import YOLO
import torch
from torchvision.transforms import Compose, Resize, CenterCrop, ToTensor, Normalize
from PIL import Image

logging.basicConfig(level=logging.INFO,
                    format='%(asctime)s [%(levelname)s] %(message)s')
logger = logging.getLogger(__name__)

# --- Config ---
KAFKA_BROKERS = os.getenv("KAFKA_BROKERS", "localhost:9092").split(",")
INPUT_TOPIC = os.getenv("INPUT_TOPIC", "camera.frames")
OUTPUT_TOPIC = os.getenv("OUTPUT_TOPIC", "detection.events")
GROUP_ID = os.getenv("GROUP_ID", "ai-inference-group")
FRAME_BUFFER_SIZE = int(os.getenv("FRAME_BUFFER_SIZE", "16"))
FIGHT_THRESHOLD = float(os.getenv("FIGHT_THRESHOLD", "0.70"))
ACCIDENT_THRESHOLD = float(os.getenv("ACCIDENT_THRESHOLD", "0.65"))
FIRE_THRESHOLD_YOLO = float(os.getenv("FIRE_THRESHOLD_YOLO", "0.70"))
OBJECT_DETECTION_COOLDOWN_S = float(os.getenv("OBJECT_DETECTION_COOLDOWN_S", "5.0"))
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

logger.info(f"Starting inference worker on device={DEVICE}")

# --- Load Models ---
yolo_model = YOLO("yolov8x.pt")
yolo_model.to(DEVICE)

# SlowFast: in production replace with pretrained torchscript
# Here using MViT as fallback if SlowFast unavailable
try:
    from torchvision.models.video import mvit_v2_s, MViT_V2_S_Weights
    action_model = mvit_v2_s(weights=MViT_V2_S_Weights.KINETICS400_V1).to(DEVICE).eval()
    logger.info("Loaded MViT action recognition model")
except Exception as e:
    logger.warning(f"Could not load action model: {e}. Using YOLO-only mode.")
    action_model = None

# Per-camera frame buffer (deque for sliding window)
frame_buffers: dict[str, deque] = {}

# Per-camera last OBJECT event timestamp (for cooldown)
last_object_event_ts: dict[str, float] = {}

# --- Kafka ---
consumer = KafkaConsumer(
    INPUT_TOPIC,
    bootstrap_servers=KAFKA_BROKERS,
    group_id=GROUP_ID,
    value_deserializer=lambda m: json.loads(m.decode("utf-8")),
    auto_offset_reset="earliest",
    enable_auto_commit=False,
    max_poll_records=10,
)

producer = KafkaProducer(
    bootstrap_servers=KAFKA_BROKERS,
    value_serializer=lambda m: json.dumps(m).encode("utf-8"),
    acks="all",
    retries=3,
)


def decode_frame(frame_hex: str) -> np.ndarray:
    """Decode hex-encoded JPEG bytes to numpy array."""
    frame_bytes = bytes.fromhex(frame_hex)
    nparr = np.frombuffer(frame_bytes, np.uint8)
    return cv2.imdecode(nparr, cv2.IMREAD_COLOR)


def run_yolo_detection(img: np.ndarray) -> dict:
    """Run YOLOv8 for fire and person detection."""
    results = yolo_model(img, verbose=False, conf=0.5)
    fire_detections = []
    person_detections = []

    for result in results:
        for box in result.boxes:
            cls_name = yolo_model.names[int(box.cls)]
            confidence = float(box.conf)
            coords = box.xyxy[0].tolist()
            bbox = {"x": coords[0], "y": coords[1], "width": coords[2]-coords[0],
                    "height": coords[3]-coords[1], "label": cls_name, "score": confidence}
            if cls_name == "fire" and confidence >= FIRE_THRESHOLD_YOLO:
                fire_detections.append(bbox)
            elif cls_name == "person":
                person_detections.append(bbox)

    return {"fire": fire_detections, "persons": person_detections}


def preprocess_frame_for_action(img: np.ndarray) -> torch.Tensor:
    """Preprocess a frame for action recognition model."""
    pil_img = Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))
    transform = Compose([
        Resize(256),
        CenterCrop(224),
        ToTensor(),
        Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
    ])
    return transform(pil_img)


def run_action_classification(frames: list) -> dict:
    """
    Run temporal action classification on a buffer of frames.
    Returns probabilities for: normal, fight, accident.
    Kinetics-400 class indices used as proxy:
      - 'punching person' ~ fight
      - 'car accident' / 'falling' ~ accident
    """
    if action_model is None or len(frames) < FRAME_BUFFER_SIZE:
        return {"fight": 0.0, "accident": 0.0, "normal": 1.0}

    try:
        tensor = torch.stack(frames[-FRAME_BUFFER_SIZE:])  # (T, C, H, W)
        tensor = tensor.permute(1, 0, 2, 3).unsqueeze(0).to(DEVICE)  # (1, C, T, H, W)

        with torch.no_grad():
            output = action_model(tensor)
        probs = torch.softmax(output, dim=1)[0]

        # Map Kinetics-400 top classes to our labels (approximate)
        fight_classes = [267, 268, 269]   # punching, boxing, wrestling
        accident_classes = [43, 44, 181]  # falling, car accident, stumbling

        fight_prob = float(probs[fight_classes].sum())
        accident_prob = float(probs[accident_classes].sum())
        normal_prob = 1.0 - fight_prob - accident_prob

        return {"fight": fight_prob, "accident": accident_prob, "normal": max(0.0, normal_prob)}
    except Exception as e:
        logger.error(f"Action classification error: {e}")
        return {"fight": 0.0, "accident": 0.0, "normal": 1.0}


def publish_detection(camera_id: str, incident_type: str, confidence: float,
                      bboxes: list, frame_index: int):
    """Publish a detection event to Kafka."""
    event = {
        "cameraId": camera_id,
        "incidentType": incident_type,
        "confidence": round(confidence, 4),
        "capturedAt": datetime.now(timezone.utc).isoformat(),
        "boundingBoxes": bboxes,
        "frameIndex": frame_index,
    }
    producer.send(OUTPUT_TOPIC, value=event, key=camera_id.encode())
    logger.warning(f"DETECTION PUBLISHED: type={incident_type} camera={camera_id} conf={confidence:.3f}")


def process_frame(data: dict):
    camera_id = data.get("cameraId")
    frame_hex = data.get("frameHex", "")
    frame_index = data.get("frameIndex", 0)

    if not camera_id or not frame_hex:
        logger.warning("Invalid frame data: missing cameraId or frameHex")
        return

    img = decode_frame(frame_hex)
    if img is None:
        logger.error(f"Failed to decode frame for camera={camera_id}")
        return

    # Step 1: YOLO — fast single-frame detection
    yolo_result = run_yolo_detection(img)

    # Fire takes priority — publish and skip temporal analysis
    if yolo_result["fire"]:
        max_conf = max(b["score"] for b in yolo_result["fire"])
        publish_detection(camera_id, "FIRE", max_conf, yolo_result["fire"], frame_index)
        return

    # Object presence signal — emit when any person/object detected, with cooldown
    all_objects = yolo_result["persons"]
    if all_objects:
        now = time.time()
        if now - last_object_event_ts.get(camera_id, 0) >= OBJECT_DETECTION_COOLDOWN_S:
            last_object_event_ts[camera_id] = now
            max_conf = max(b["score"] for b in all_objects)
            publish_detection(camera_id, "OBJECT", max_conf, all_objects, frame_index)
            logger.info(f"OBJECT detected: camera={camera_id} count={len(all_objects)} conf={max_conf:.3f}")

    # Step 2: Buffer frame for temporal action analysis
    if camera_id not in frame_buffers:
        frame_buffers[camera_id] = deque(maxlen=FRAME_BUFFER_SIZE)

    preprocessed = preprocess_frame_for_action(img)
    frame_buffers[camera_id].append(preprocessed)

    # Step 3: Run action classification when buffer is full
    if len(frame_buffers[camera_id]) == FRAME_BUFFER_SIZE:
        probs = run_action_classification(list(frame_buffers[camera_id]))
        person_count = len(yolo_result["persons"])

        if probs["fight"] >= FIGHT_THRESHOLD and person_count >= 2:
            bboxes = yolo_result["persons"]
            publish_detection(camera_id, "FIGHT", probs["fight"], bboxes, frame_index)
        elif probs["accident"] >= ACCIDENT_THRESHOLD:
            publish_detection(camera_id, "ACCIDENT", probs["accident"], [], frame_index)
        else:
            logger.debug(f"Normal: camera={camera_id} fight={probs['fight']:.3f} accident={probs['accident']:.3f}")


# --- Main Loop ---
logger.info(f"Listening on topic={INPUT_TOPIC}")
try:
    for message in consumer:
        try:
            start = time.time()
            process_frame(message.value)
            consumer.commit()
            elapsed_ms = (time.time() - start) * 1000
            logger.debug(f"Frame processed in {elapsed_ms:.1f}ms")
        except Exception as e:
            logger.error(f"Error processing frame: {e}", exc_info=True)
except KeyboardInterrupt:
    logger.info("Shutting down inference worker")
finally:
    consumer.close()
    producer.flush()
    producer.close()
