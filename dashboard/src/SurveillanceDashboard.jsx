import { useState, useEffect, useRef, useCallback } from "react";
import { saveClip, getAllClips, deleteClip } from "./clipStorage";

const BACKEND_URL = "http://localhost:8000";

const INCIDENT_TYPES = {
  FIGHT:    { color: "#ef4444", bg: "#450a0a", icon: "⚔️",  label: "Fight"    },
  FIRE:     { color: "#f97316", bg: "#431407", icon: "🔥",  label: "Fire"     },
  ACCIDENT: { color: "#eab308", bg: "#422006", icon: "💥",  label: "Accident" },
};

const CAMERAS = [
  { id: "cam-001", name: "Main Gate",       location: "Building A", zone: "Perimeter", status: "ACTIVE", ipUrl: "http://10.144.20.43:8080/video" },
  { id: "cam-002", name: "Lobby Floor 1",   location: "Building A", zone: "Interior",  status: "ACTIVE" },
  { id: "cam-003", name: "Parking Lot B",   location: "Outdoor",    zone: "Perimeter", status: "ACTIVE" },
  { id: "cam-004", name: "Server Room",     location: "Building B", zone: "Restricted",status: "ACTIVE" },
  { id: "cam-005", name: "Cafeteria",       location: "Building A", zone: "Interior",  status: "ACTIVE" },
  { id: "cam-006", name: "Exit Gate South", location: "Building B", zone: "Perimeter", status: "OFFLINE"},
];

// Only cameras with a real IP stream configured
const LIVE_CAMERAS = CAMERAS.filter(c => c.ipUrl && c.status !== "OFFLINE");

// ── Recording helpers ─────────────────────────────────────────────────────────

// ── Snapshot capture ──────────────────────────────────────────────────────────

function makePlaceholderSnapshot(incident) {
  return new Promise((resolve) => {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 360;
    const cx = c.getContext("2d");
    cx.fillStyle = "#0f172a";
    cx.fillRect(0, 0, 640, 360);
    // grid lines
    cx.strokeStyle = "rgba(14,165,233,0.06)";
    cx.lineWidth = 1;
    for (let x = 0; x < 640; x += 40) { cx.beginPath(); cx.moveTo(x, 0); cx.lineTo(x, 360); cx.stroke(); }
    for (let y = 0; y < 360; y += 40) { cx.beginPath(); cx.moveTo(0, y); cx.lineTo(640, y); cx.stroke(); }
    const color = INCIDENT_TYPES[incident.incidentType]?.color ?? "#ef4444";
    cx.fillStyle = color + "22";
    cx.fillRect(0, 0, 640, 360);
    cx.fillStyle = color;
    cx.font = "bold 30px monospace";
    cx.textAlign = "center";
    cx.fillText(`⚠ ${incident.incidentType} DETECTED`, 320, 145);
    cx.fillStyle = "#94a3b8";
    cx.font = "16px monospace";
    cx.fillText(incident.cameraName, 320, 185);
    cx.fillStyle = "#64748b";
    cx.font = "13px monospace";
    cx.fillText(`${Math.round(incident.confidence * 100)}% confidence`, 320, 215);
    _burnTimestamp(cx, incident);
    c.toBlob(resolve, "image/jpeg", 0.92);
  });
}

function _burnTimestamp(ctx, incident) {
  ctx.fillStyle = "rgba(0,0,0,0.72)";
  ctx.fillRect(0, 330, 640, 30);
  ctx.fillStyle = "#ffffff";
  ctx.font = "11px monospace";
  ctx.textAlign = "left";
  ctx.fillText(
    `${incident.incidentType}  |  ${incident.cameraId}  |  ${new Date().toLocaleString()}  |  ${Math.round(incident.confidence * 100)}% conf`,
    8, 350,
  );
}

function captureSnapshot(imgEl, incident) {
  return new Promise((resolve) => {
    if (!imgEl || imgEl.naturalWidth === 0) {
      makePlaceholderSnapshot(incident).then(resolve);
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = 640; canvas.height = 360;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(imgEl, 0, 0, 640, 360);
    _burnTimestamp(ctx, incident);

    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else makePlaceholderSnapshot(incident).then(resolve);
      }, "image/jpeg", 0.92);
    } catch {
      // Cross-origin image tainted the canvas — use placeholder
      makePlaceholderSnapshot(incident).then(resolve);
    }
  });
}

// ── Backend API ───────────────────────────────────────────────────────────────

async function postRecordingToBackend(blob, meta) {
  const fd = new FormData();
  fd.append("file", blob, `${meta.incidentId}.webm`);
  fd.append("cameraId",     meta.cameraId);
  fd.append("incidentType", meta.incidentType);
  fd.append("incidentId",   meta.incidentId);
  await fetch(`${BACKEND_URL}/api/recordings`, { method: "POST", body: fd });
}

async function postSnapshotToBackend(blob, meta) {
  const fd = new FormData();
  fd.append("file", blob, `${meta.incidentId}.jpg`);
  fd.append("cameraId",     meta.cameraId);
  fd.append("incidentType", meta.incidentType);
  fd.append("incidentId",   meta.incidentId);
  fd.append("confidence",   String(meta.confidence));
  await fetch(`${BACKEND_URL}/api/snapshots`, { method: "POST", body: fd });
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function generateIncident(id) {
  const types = ["FIGHT", "FIRE", "ACCIDENT"];
  const type  = types[Math.floor(Math.random() * types.length)];
  const cam   = LIVE_CAMERAS[Math.floor(Math.random() * LIVE_CAMERAS.length)];
  return {
    id:              `INC-${String(id).padStart(4, "0")}`,
    cameraId:        cam.id,
    cameraName:      cam.name,
    cameraLocation:  cam.location,
    zone:            cam.zone,
    incidentType:    type,
    confidence:      0.75 + Math.random() * 0.25,
    detectedAt:      new Date(Date.now() - Math.floor(Math.random() * 3600000)),
    status:          Math.random() > 0.3 ? "OPEN" : "RESOLVED",
    alertSent:       true,
  };
}

const INITIAL_INCIDENTS = [];

function timeAgo(date) {
  const diff = (Date.now() - new Date(date)) / 1000;
  if (diff < 60)   return `${Math.floor(diff)}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

// ── Sub-components ────────────────────────────────────────────────────────────

function ConfidenceBar({ value }) {
  const pct   = Math.round(value * 100);
  const color = pct >= 90 ? "#ef4444" : pct >= 80 ? "#f97316" : "#eab308";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
      <div style={{ flex: 1, height: 4, background: "#1e293b", borderRadius: 2, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: 2, transition: "width 0.3s" }} />
      </div>
      <span style={{ fontSize: 11, color: "#94a3b8", minWidth: 32 }}>{pct}%</span>
    </div>
  );
}

function CameraFeed({ camera, incidents, imgRef, isRecording, onClick }) {
  const camIncidents = incidents.filter(i => i.cameraId === camera.id && i.status === "OPEN");
  const latest    = camIncidents[0];
  const isOffline = camera.status === "OFFLINE";

  return (
    <div
      onClick={isOffline ? undefined : onClick}
      style={{
        background:   "#0f172a",
        border:       `1px solid ${latest ? INCIDENT_TYPES[latest.incidentType].color + "44" : "#1e293b"}`,
        borderRadius: 8,
        overflow:     "hidden",
        position:     "relative",
        boxShadow:    latest ? `0 0 16px ${INCIDENT_TYPES[latest.incidentType].color}22` : "none",
        transition:   "all 0.4s ease",
        cursor:       isOffline ? "default" : "pointer",
      }}
    >
      <div style={{
        aspectRatio: "16/9",
        background: isOffline
          ? "#0a0a0a"
          : "linear-gradient(135deg, #0f172a 0%, #1a1a2e 50%, #0d1117 100%)",
        position: "relative", display: "flex",
        alignItems: "center", justifyContent: "center", overflow: "hidden",
      }}>
        {!isOffline && (
          <>
            {camera.ipUrl ? (
              <img
                ref={imgRef}
                src={camera.ipUrl}
                alt={`${camera.name} live feed`}
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
                onError={e => { e.target.style.display = "none"; }}
              />
            ) : (
              <>
                <div style={{
                  position: "absolute", inset: 0,
                  backgroundImage: "repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,0,0,0.15) 2px, rgba(0,0,0,0.15) 4px)",
                  pointerEvents: "none",
                }} />
                <div style={{
                  position: "absolute", inset: 0,
                  backgroundImage: "linear-gradient(rgba(14,165,233,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(14,165,233,0.04) 1px, transparent 1px)",
                  backgroundSize: "40px 40px",
                }} />
                <img ref={imgRef} alt="" style={{ display: "none" }} />
                <div style={{ fontSize: 32, opacity: 0.15 }}>📷</div>
              </>
            )}

            {latest && (
              <div style={{
                position: "absolute", inset: 0,
                background: `${INCIDENT_TYPES[latest.incidentType].color}15`,
                display: "flex", alignItems: "center", justifyContent: "center",
                animation: "pulse 1.5s ease-in-out infinite",
              }}>
                <div style={{
                  background: `${INCIDENT_TYPES[latest.incidentType].bg}ee`,
                  border:     `2px solid ${INCIDENT_TYPES[latest.incidentType].color}`,
                  borderRadius: 8, padding: "8px 14px",
                  display: "flex", alignItems: "center", gap: 8,
                }}>
                  <span style={{ fontSize: 20 }}>{INCIDENT_TYPES[latest.incidentType].icon}</span>
                  <div>
                    <div style={{ color: INCIDENT_TYPES[latest.incidentType].color, fontFamily: "'Space Mono', monospace", fontSize: 12, fontWeight: 700 }}>
                      {INCIDENT_TYPES[latest.incidentType].label.toUpperCase()} DETECTED
                    </div>
                    <div style={{ color: "#94a3b8", fontSize: 10 }}>{Math.round(latest.confidence * 100)}% confidence</div>
                  </div>
                </div>
              </div>
            )}

            <div style={{
              position: "absolute", top: 8, left: 8,
              display: "flex", alignItems: "center", gap: 4,
              background: isRecording ? "rgba(239,68,68,0.85)" : "rgba(0,0,0,0.6)",
              borderRadius: 4, padding: "2px 6px", transition: "background 0.3s",
            }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#ef4444", animation: isRecording ? "blink 0.5s step-end infinite" : "blink 1s step-end infinite" }} />
              <span style={{ color: "#fff", fontSize: 9, fontFamily: "'Space Mono', monospace" }}>
                {isRecording ? "RECORDING" : "REC"}
              </span>
            </div>

            {/* View mode hint */}
            <div style={{ position: "absolute", bottom: 6, right: 6, background: "rgba(0,0,0,0.55)", borderRadius: 3, padding: "2px 6px" }}>
              <span style={{ color: "#64748b", fontSize: 9, fontFamily: "'Space Mono', monospace" }}>CLICK TO VIEW</span>
            </div>
          </>
        )}

        {isOffline && (
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 28, marginBottom: 4 }}>📵</div>
            <div style={{ color: "#475569", fontSize: 11, fontFamily: "'Space Mono', monospace" }}>OFFLINE</div>
          </div>
        )}
      </div>

      <div style={{ padding: "8px 10px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ color: "#e2e8f0", fontSize: 12, fontWeight: 600 }}>{camera.name}</div>
          <div style={{
            fontSize: 9, padding: "2px 6px", borderRadius: 3,
            background: isOffline ? "#1e293b" : "#052e16",
            color: isOffline ? "#64748b" : "#22c55e",
            fontFamily: "'Space Mono', monospace",
          }}>
            {isOffline ? "OFFLINE" : "LIVE"}
          </div>
        </div>
        <div style={{ color: "#64748b", fontSize: 10, marginTop: 2 }}>{camera.location} · {camera.zone}</div>
        {camIncidents.length > 0 && (
          <div style={{ color: "#ef4444", fontSize: 10, marginTop: 4 }}>
            ⚠ {camIncidents.length} active alert{camIncidents.length > 1 ? "s" : ""}
          </div>
        )}
      </div>
    </div>
  );
}

// ── View Mode Overlay ─────────────────────────────────────────────────────────

function ViewModeOverlay({ camera, incidents, imgRef, isRecording, snapshots, onClose }) {
  const camIncidents = incidents.filter(i => i.cameraId === camera.id);
  const latest       = camIncidents.find(i => i.status === "OPEN");
  const camSnaps     = snapshots.filter(s => s.cameraId === camera.id);

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 500,
      background: "rgba(2,6,23,0.97)",
      display: "flex", flexDirection: "column",
    }}>
      {/* Header */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "12px 20px", borderBottom: "1px solid #1e293b", background: "#0a0f1e",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 8, height: 8, borderRadius: "50%", background: "#22c55e", animation: "blink 2s step-end infinite" }} />
          <span style={{ fontFamily: "'Space Mono', monospace", color: "#e2e8f0", fontSize: 14, fontWeight: 700, letterSpacing: 1 }}>
            VIEW MODE
          </span>
          <span style={{ color: "#334155", fontSize: 16 }}>|</span>
          <span style={{ color: "#94a3b8", fontSize: 13 }}>{camera.name}</span>
          <span style={{ color: "#64748b", fontSize: 11 }}>{camera.location} · {camera.zone}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {isRecording && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, background: "rgba(239,68,68,0.15)", padding: "5px 12px", borderRadius: 6, border: "1px solid #ef444466" }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#ef4444", animation: "blink 0.5s step-end infinite" }} />
              <span style={{ color: "#ef4444", fontSize: 11, fontFamily: "'Space Mono', monospace" }}>RECORDING → DISK</span>
            </div>
          )}
          <button
            onClick={onClose}
            style={{ background: "#1e293b", border: "1px solid #334155", color: "#e2e8f0", padding: "6px 16px", borderRadius: 6, cursor: "pointer", fontSize: 12, fontFamily: "'Space Mono', monospace" }}
          >
            ✕ CLOSE
          </button>
        </div>
      </div>

      {/* Body */}
      <div style={{ flex: 1, display: "flex", gap: 0, overflow: "hidden" }}>

        {/* Camera feed - main area */}
        <div style={{ flex: 3, position: "relative", background: "#000", margin: 16, borderRadius: 10, overflow: "hidden", border: latest ? `2px solid ${INCIDENT_TYPES[latest.incidentType].color}88` : "2px solid #1e293b" }}>
          {camera.ipUrl ? (
            <img
              ref={imgRef}
              src={camera.ipUrl}
              alt={camera.name}
              style={{ width: "100%", height: "100%", objectFit: "cover" }}
              onError={e => { e.target.style.display = "none"; }}
            />
          ) : (
            <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg, #0f172a, #1a1a2e)" }}>
              <div style={{ fontSize: 80, opacity: 0.15 }}>📷</div>
              <div style={{ color: "#334155", fontFamily: "'Space Mono', monospace", fontSize: 14, marginTop: 12 }}>NO LIVE FEED</div>
            </div>
          )}

          {/* Incident alert overlay */}
          {latest && (
            <div style={{ position: "absolute", top: 16, right: 16 }}>
              <div style={{
                background: `${INCIDENT_TYPES[latest.incidentType].bg}ee`,
                border:     `2px solid ${INCIDENT_TYPES[latest.incidentType].color}`,
                borderRadius: 10, padding: "14px 22px",
                display: "flex", alignItems: "center", gap: 14,
                animation: "pulse 1.5s ease-in-out infinite",
                boxShadow: `0 0 30px ${INCIDENT_TYPES[latest.incidentType].color}44`,
              }}>
                <span style={{ fontSize: 36 }}>{INCIDENT_TYPES[latest.incidentType].icon}</span>
                <div>
                  <div style={{ color: INCIDENT_TYPES[latest.incidentType].color, fontFamily: "'Space Mono', monospace", fontSize: 16, fontWeight: 700 }}>
                    {INCIDENT_TYPES[latest.incidentType].label.toUpperCase()} DETECTED
                  </div>
                  <div style={{ color: "#94a3b8", fontSize: 12, marginTop: 3 }}>
                    {Math.round(latest.confidence * 100)}% confidence · {timeAgo(latest.detectedAt)}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Camera badge */}
          <div style={{ position: "absolute", bottom: 12, left: 12, display: "flex", gap: 6 }}>
            <div style={{ background: "rgba(0,0,0,0.7)", borderRadius: 4, padding: "3px 8px", fontSize: 10, color: "#22c55e", fontFamily: "'Space Mono', monospace" }}>LIVE</div>
            <div style={{ background: "rgba(0,0,0,0.7)", borderRadius: 4, padding: "3px 8px", fontSize: 10, color: "#94a3b8", fontFamily: "'Space Mono', monospace" }}>{camera.id.toUpperCase()}</div>
          </div>
        </div>

        {/* Side panel */}
        <div style={{ width: 300, display: "flex", flexDirection: "column", gap: 12, padding: "16px 16px 16px 0", overflowY: "auto" }}>

          {/* Recent detections */}
          <div style={{ color: "#475569", fontSize: 10, fontFamily: "'Space Mono', monospace", letterSpacing: 1 }}>RECENT DETECTIONS</div>
          {camIncidents.length === 0 && (
            <div style={{ color: "#334155", fontSize: 11, fontFamily: "'Space Mono', monospace", textAlign: "center", padding: "20px 0" }}>NO DETECTIONS</div>
          )}
          {camIncidents.slice(0, 6).map(inc => (
            <div key={inc.id} style={{
              background: inc.status === "OPEN" ? `${INCIDENT_TYPES[inc.incidentType].bg}55` : "#0f172a",
              border:     `1px solid ${inc.status === "OPEN" ? INCIDENT_TYPES[inc.incidentType].color + "44" : "#1e293b"}`,
              borderRadius: 6, padding: "8px 12px",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16 }}>{INCIDENT_TYPES[inc.incidentType].icon}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ color: INCIDENT_TYPES[inc.incidentType].color, fontSize: 11, fontWeight: 700, fontFamily: "'Space Mono', monospace" }}>
                    {INCIDENT_TYPES[inc.incidentType].label}
                  </div>
                  <div style={{ color: "#64748b", fontSize: 10 }}>{timeAgo(inc.detectedAt)}</div>
                </div>
                <ConfidenceBar value={inc.confidence} />
              </div>
            </div>
          ))}

          {/* Snapshots for this camera */}
          {camSnaps.length > 0 && (
            <>
              <div style={{ color: "#475569", fontSize: 10, fontFamily: "'Space Mono', monospace", letterSpacing: 1, marginTop: 8 }}>INCIDENT SNAPSHOTS</div>
              {camSnaps.slice(0, 5).map(snap => (
                <div key={snap.filename} style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 6, overflow: "hidden" }}>
                  <img
                    src={`${BACKEND_URL}/api/snapshots/${snap.filename}`}
                    alt={snap.filename}
                    style={{ width: "100%", display: "block" }}
                    onError={e => { e.target.style.display = "none"; }}
                  />
                  <div style={{ padding: "4px 8px", display: "flex", justifyContent: "space-between" }}>
                    <span style={{ fontSize: 9, color: INCIDENT_TYPES[snap.incidentType]?.color ?? "#94a3b8", fontFamily: "'Space Mono', monospace" }}>{snap.incidentType}</span>
                    <span style={{ fontSize: 9, color: "#475569" }}>{new Date(snap.savedAt).toLocaleTimeString()}</span>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Incident row ──────────────────────────────────────────────────────────────

function IncidentRow({ incident, onResolve, hasClip, hasSnapshot }) {
  const meta   = INCIDENT_TYPES[incident.incidentType];
  const isOpen = incident.status === "OPEN";

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 10,
      padding: "10px 14px", borderRadius: 6,
      background: isOpen ? `${meta.bg}55` : "transparent",
      border: `1px solid ${isOpen ? meta.color + "33" : "#1e293b"}`,
      marginBottom: 4, transition: "all 0.2s",
    }}>
      <span style={{ fontSize: 18 }}>{meta.icon}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ color: meta.color, fontSize: 11, fontWeight: 700, fontFamily: "'Space Mono', monospace" }}>{meta.label}</span>
          <span style={{ color: "#475569", fontSize: 10 }}>·</span>
          <span style={{ color: "#94a3b8", fontSize: 11 }}>{incident.cameraName}</span>
          <span style={{ color: "#475569", fontSize: 10 }}>·</span>
          <span style={{ color: "#64748b", fontSize: 10 }}>{incident.zone}</span>
          {hasClip && (
            <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 3, background: "#1e293b", color: "#38bdf8", fontFamily: "'Space Mono', monospace" }}>CLIP</span>
          )}
          {hasSnapshot && (
            <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 3, background: "#1e293b", color: "#f97316", fontFamily: "'Space Mono', monospace" }}>SNAP</span>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 2, alignItems: "center" }}>
          <span style={{ color: "#475569", fontSize: 10, fontFamily: "'Space Mono', monospace" }}>{incident.id}</span>
          <span style={{ color: "#475569", fontSize: 10 }}>{timeAgo(incident.detectedAt)}</span>
        </div>
      </div>
      <div style={{ width: 90 }}><ConfidenceBar value={incident.confidence} /></div>
      {isOpen && (
        <button
          onClick={() => onResolve(incident.id)}
          style={{ background: "#1e293b", border: "1px solid #334155", color: "#94a3b8", fontSize: 10, padding: "3px 8px", borderRadius: 4, cursor: "pointer", fontFamily: "'Space Mono', monospace", whiteSpace: "nowrap" }}
          onMouseEnter={e => { e.target.style.background = "#334155"; e.target.style.color = "#e2e8f0"; }}
          onMouseLeave={e => { e.target.style.background = "#1e293b"; e.target.style.color = "#94a3b8"; }}
        >
          ✓ Resolve
        </button>
      )}
      {!isOpen && <div style={{ color: "#22c55e", fontSize: 10, fontFamily: "'Space Mono', monospace" }}>RESOLVED</div>}
    </div>
  );
}

// ── Recording row ─────────────────────────────────────────────────────────────

function RecordingRow({ clip, onDelete }) {
  const [blobUrl, setBlobUrl] = useState(null);
  const meta = INCIDENT_TYPES[clip.incidentType] ?? INCIDENT_TYPES.FIGHT;

  const play = () => {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    setBlobUrl(clip.blob ? URL.createObjectURL(clip.blob) : `${BACKEND_URL}/api/recordings/${clip.filename}`);
  };

  const download = () => {
    const url = clip.blob ? URL.createObjectURL(clip.blob) : `${BACKEND_URL}/api/recordings/${clip.filename}`;
    const a = document.createElement("a");
    a.href     = url;
    a.download = clip.filename ?? `${clip.id}.webm`;
    a.click();
    if (clip.blob) URL.revokeObjectURL(url);
  };

  const label    = clip.cameraName ?? clip.cameraId ?? "";
  const zone     = clip.zone ?? "";
  const savedAt  = clip.savedAt ? new Date(clip.savedAt).toLocaleString() : "";
  const sizeKb   = clip.blob ? (clip.blob.size / 1024).toFixed(0) : clip.size ? (clip.size / 1024).toFixed(0) : "?";

  return (
    <div style={{ borderRadius: 8, border: "1px solid #1e293b", background: "#0f172a", marginBottom: 8, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px" }}>
        <span style={{ fontSize: 18 }}>{meta.icon}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ color: meta.color, fontSize: 11, fontWeight: 700, fontFamily: "'Space Mono', monospace" }}>{meta.label}</span>
            {label && <><span style={{ color: "#475569", fontSize: 10 }}>·</span><span style={{ color: "#94a3b8", fontSize: 11 }}>{label}</span></>}
            {zone  && <><span style={{ color: "#475569", fontSize: 10 }}>·</span><span style={{ color: "#64748b", fontSize: 10 }}>{zone}</span></>}
            {clip.fromDisk && <span style={{ fontSize: 9, padding: "1px 5px", borderRadius: 3, background: "#052e16", color: "#22c55e", fontFamily: "'Space Mono', monospace" }}>DISK</span>}
          </div>
          <div style={{ color: "#475569", fontSize: 10, marginTop: 2 }}>{savedAt} · {sizeKb} KB</div>
        </div>
        <button onClick={play}                          style={btnStyle("#1e40af", "#93c5fd")}>▶ Play</button>
        <button onClick={download}                      style={btnStyle("#052e16", "#22c55e")}>↓ Save</button>
        {clip.id && <button onClick={() => onDelete(clip.id)} style={btnStyle("#450a0a", "#ef4444")}>✕</button>}
      </div>
      {blobUrl && (
        <div style={{ padding: "0 14px 12px" }}>
          <video src={blobUrl} controls autoPlay style={{ width: "100%", borderRadius: 6, background: "#000", maxHeight: 300 }} />
        </div>
      )}
    </div>
  );
}

// ── Snapshot row ──────────────────────────────────────────────────────────────

function SnapshotThumb({ snap }) {
  const [zoomed, setZoomed] = useState(false);
  const meta = INCIDENT_TYPES[snap.incidentType] ?? INCIDENT_TYPES.FIGHT;

  const download = (e) => {
    e.stopPropagation();
    const a = document.createElement("a");
    a.href = `${BACKEND_URL}/api/snapshots/${snap.filename}`;
    a.download = snap.filename;
    a.click();
  };

  return (
    <>
      <div
        onClick={() => setZoomed(true)}
        title={new Date(snap.savedAt).toLocaleString()}
        style={{ cursor: "pointer", borderRadius: 6, border: `1px solid ${meta.color}33`, background: "#0f172a", overflow: "hidden", position: "relative" }}
      >
        <img
          src={`${BACKEND_URL}/api/snapshots/${snap.filename}`}
          alt={snap.filename}
          style={{ width: "100%", aspectRatio: "1/1", objectFit: "cover", display: "block" }}
          onError={e => { e.target.style.display = "none"; }}
        />
        <div style={{ padding: "4px 6px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 9, color: "#64748b", fontFamily: "'Space Mono', monospace" }}>
            {new Date(snap.savedAt).toLocaleTimeString()}
          </span>
          <button onClick={download} style={{ background: "none", border: "none", color: "#22c55e", fontSize: 10, cursor: "pointer", padding: 0 }}>↓</button>
        </div>
      </div>

      {zoomed && (
        <div
          onClick={() => setZoomed(false)}
          style={{ position: "fixed", inset: 0, zIndex: 2000, background: "rgba(0,0,0,0.88)", display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          <img
            src={`${BACKEND_URL}/api/snapshots/${snap.filename}`}
            alt={snap.filename}
            style={{ maxWidth: "90vw", maxHeight: "90vh", borderRadius: 8, boxShadow: `0 0 40px ${meta.color}55` }}
          />
        </div>
      )}
    </>
  );
}

function btnStyle(bg, color) {
  return { background: bg, border: `1px solid ${color}44`, color, fontSize: 10, padding: "3px 9px", borderRadius: 4, cursor: "pointer", fontFamily: "'Space Mono', monospace", whiteSpace: "nowrap" };
}

// ── Recording viewer ──────────────────────────────────────────────────────────

function RecordingViewer({ recordings, selectedIdx, onSelect, onDelete, backendOnline, diskCount }) {
  const [blobUrl, setBlobUrl] = useState(null);
  const videoRef = useRef(null);

  const clip = recordings[selectedIdx] ?? null;

  useEffect(() => {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    if (!clip) { setBlobUrl(null); return; }
    const url = clip.blob
      ? URL.createObjectURL(clip.blob)
      : `${BACKEND_URL}/api/recordings/${clip.filename}`;
    setBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selectedIdx, clip?.id ?? clip?.filename]); // eslint-disable-line

  useEffect(() => {
    if (videoRef.current) { videoRef.current.load(); videoRef.current.play().catch(() => {}); }
  }, [blobUrl]);

  const prev = () => onSelect(idx => Math.max(0, idx - 1));
  const next = () => onSelect(idx => Math.min(recordings.length - 1, idx + 1));

  const download = () => {
    if (!clip) return;
    const url = clip.blob ? URL.createObjectURL(clip.blob) : `${BACKEND_URL}/api/recordings/${clip.filename}`;
    const a = document.createElement("a");
    a.href = url; a.download = clip.filename ?? `${clip.id}.webm`; a.click();
    if (clip.blob) URL.revokeObjectURL(url);
  };

  if (recordings.length === 0) return (
    <div>
      {!backendOnline && (
        <div style={{ background: "#1e293b", border: "1px solid #334155", borderRadius: 6, padding: "8px 14px", marginBottom: 12, fontSize: 11, color: "#94a3b8", fontFamily: "'Space Mono', monospace" }}>
          ⚠ Backend offline — recordings saved to browser only.
        </div>
      )}
      <div style={{ textAlign: "center", color: "#334155", padding: 60, fontFamily: "'Space Mono', monospace", fontSize: 12 }}>
        NO RECORDINGS YET — RECORDING STARTS AUTOMATICALLY ON OBJECT DETECTION
      </div>
    </div>
  );

  const meta = clip ? (INCIDENT_TYPES[clip.incidentType] ?? INCIDENT_TYPES.FIGHT) : INCIDENT_TYPES.FIGHT;

  return (
    <div style={{ display: "flex", gap: 14, height: "85vh" }}>

      {/* Left — scrollable list */}
      <div style={{ width: 220, display: "flex", flexDirection: "column", gap: 0, overflowY: "auto", borderRight: "1px solid #1e293b", paddingRight: 10 }}>
        <div style={{ color: "#475569", fontSize: 10, fontFamily: "'Space Mono', monospace", letterSpacing: 1, marginBottom: 8, paddingBottom: 8, borderBottom: "1px solid #1e293b" }}>
          {recordings.length} CLIPS · DISK {diskCount}
        </div>
        {recordings.map((c, i) => {
          const m     = INCIDENT_TYPES[c.incidentType] ?? INCIDENT_TYPES.FIGHT;
          const label = c.cameraName ?? c.cameraId ?? "";
          const isActive = i === selectedIdx;
          return (
            <div
              key={c.id ?? c.filename ?? i}
              onClick={() => onSelect(i)}
              style={{
                display: "flex", alignItems: "center", gap: 8,
                padding: "9px 10px", borderRadius: 6, marginBottom: 2,
                background: isActive ? "#1e293b" : "transparent",
                border: `1px solid ${isActive ? m.color + "55" : "transparent"}`,
                cursor: "pointer", transition: "all 0.15s",
              }}
              onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = "#0f172a"; }}
              onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = "transparent"; }}
            >
              <div style={{ width: 28, height: 28, borderRadius: 6, background: m.bg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, flexShrink: 0 }}>
                {m.icon}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ color: isActive ? m.color : "#94a3b8", fontSize: 11, fontWeight: 600, fontFamily: "'Space Mono', monospace", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {m.label} · {label}
                </div>
                <div style={{ color: "#475569", fontSize: 9 }}>
                  {c.savedAt ? new Date(c.savedAt).toLocaleString() : ""}
                </div>
              </div>
              {isActive && <div style={{ width: 4, height: 4, borderRadius: "50%", background: m.color, flexShrink: 0 }} />}
            </div>
          );
        })}
      </div>

      {/* Right — player */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 12 }}>

        {/* Counter + navigation */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ color: meta.color, fontSize: 20 }}>{meta.icon}</span>
            <span style={{ color: "#e2e8f0", fontSize: 14, fontWeight: 600 }}>{meta.label}</span>
            {clip?.cameraName && <><span style={{ color: "#334155" }}>·</span><span style={{ color: "#94a3b8", fontSize: 13 }}>{clip.cameraName}</span></>}
            {clip?.fromDisk && <span style={{ fontSize: 9, padding: "2px 6px", borderRadius: 3, background: "#052e16", color: "#22c55e", fontFamily: "'Space Mono', monospace" }}>DISK</span>}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ color: "#475569", fontSize: 11, fontFamily: "'Space Mono', monospace" }}>
              {selectedIdx + 1} / {recordings.length}
            </span>
            <button
              onClick={prev}
              disabled={selectedIdx === 0}
              style={{ ...btnStyle("#1e293b", "#94a3b8"), opacity: selectedIdx === 0 ? 0.3 : 1, fontSize: 14, padding: "4px 12px" }}
            >
              ‹ PREV
            </button>
            <button
              onClick={next}
              disabled={selectedIdx === recordings.length - 1}
              style={{ ...btnStyle("#1e293b", "#94a3b8"), opacity: selectedIdx === recordings.length - 1 ? 0.3 : 1, fontSize: 14, padding: "4px 12px" }}
            >
              NEXT ›
            </button>
            <button onClick={download} style={btnStyle("#052e16", "#22c55e")}>↓ Download</button>
            {clip?.id && (
              <button
                onClick={() => { onDelete(clip.id); onSelect(i => Math.max(0, i - 1)); }}
                style={btnStyle("#450a0a", "#ef4444")}
              >
                ✕ Delete
              </button>
            )}
          </div>
        </div>

        {/* Video player */}
        <div style={{ flex: 1, background: "#000", borderRadius: 10, overflow: "hidden", position: "relative", border: `1px solid ${meta.color}33` }}>
          {blobUrl ? (
            <video
              ref={videoRef}
              src={blobUrl}
              controls
              style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
            />
          ) : (
            <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <div style={{ color: "#334155", fontFamily: "'Space Mono', monospace", fontSize: 13 }}>SELECT A RECORDING</div>
            </div>
          )}
        </div>

        {/* Metadata bar */}
        {clip && (
          <div style={{ display: "flex", gap: 16, padding: "8px 14px", background: "#0f172a", borderRadius: 6, border: "1px solid #1e293b" }}>
            {[
              ["TYPE",       meta.label],
              ["CAMERA",     clip.cameraName ?? clip.cameraId ?? "—"],
              ["SAVED",      clip.savedAt ? new Date(clip.savedAt).toLocaleString() : "—"],
              ["SIZE",       clip.blob ? `${(clip.blob.size/1024).toFixed(0)} KB` : clip.size ? `${(clip.size/1024).toFixed(0)} KB` : "—"],
              ["CONFIDENCE", clip.confidence ? `${Math.round(clip.confidence * 100)}%` : "—"],
            ].map(([k, v]) => (
              <div key={k} style={{ flex: 1 }}>
                <div style={{ color: "#475569", fontSize: 9, fontFamily: "'Space Mono', monospace", letterSpacing: 1 }}>{k}</div>
                <div style={{ color: "#e2e8f0", fontSize: 12, marginTop: 2 }}>{v}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({ label, value, sub, color, icon }) {
  return (
    <div style={{ background: "#0f172a", border: `1px solid ${color}33`, borderRadius: 8, padding: "14px 16px", flex: 1, minWidth: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <div style={{ color: "#64748b", fontSize: 11, marginBottom: 6 }}>{label}</div>
          <div style={{ color, fontSize: 26, fontWeight: 700, fontFamily: "'Space Mono', monospace", lineHeight: 1 }}>{value}</div>
          {sub && <div style={{ color: "#475569", fontSize: 10, marginTop: 4 }}>{sub}</div>}
        </div>
        <div style={{ fontSize: 24, opacity: 0.7 }}>{icon}</div>
      </div>
    </div>
  );
}

// ── Main dashboard ────────────────────────────────────────────────────────────

export default function SurveillanceDashboard() {
  const [incidents,        setIncidents]        = useState(INITIAL_INCIDENTS);
  const [activeFilter,     setActiveFilter]     = useState("ALL");
  const [tab,              setTab]              = useState("live");
  const [alertQueue,       setAlertQueue]       = useState([]);
  const [recordings,       setRecordings]       = useState([]);
  const [diskRecordings,   setDiskRecordings]   = useState([]);
  const [snapshots,        setSnapshots]        = useState([]);
  const [activeRecordings, setActiveRecordings] = useState(new Set());
  const [savedIncidentIds, setSavedIncidentIds] = useState(new Set());
  const [viewCamera,       setViewCamera]       = useState(null);
  const [backendOnline,    setBackendOnline]    = useState(false);
  const [wsConnected,      setWsConnected]      = useState(false);
  const [selectedRecIdx,   setSelectedRecIdx]   = useState(0);

  const incidentCounter   = useRef(1);
  const imgRefs           = useRef({});
  const viewImgRef        = useRef(null);
  const recorderRegistry  = useRef({});   // cameraId → { recorder, drawInterval, stopTimer, meta }
  const backendOnlineRef  = useRef(false);
  const viewCameraRef     = useRef(null);

  // ── Backend health + initial data load ──────────────────────────────────────

  const loadDiskData = useCallback(async () => {
    try {
      const [recRes, snapRes] = await Promise.all([
        fetch(`${BACKEND_URL}/api/recordings`),
        fetch(`${BACKEND_URL}/api/snapshots`),
      ]);
      if (recRes.ok)  setDiskRecordings((await recRes.json()).map(r => ({ ...r, fromDisk: true })));
      if (snapRes.ok) setSnapshots(await snapRes.json());
    } catch {}
  }, []);

  useEffect(() => {
    const check = async () => {
      try {
        const res = await fetch(`${BACKEND_URL}/health`, { signal: AbortSignal.timeout(2000) });
        const online = res.ok;
        setBackendOnline(online);
        if (online) loadDiskData();
      } catch {
        setBackendOnline(false);
      }
    };
    check();
    const t = setInterval(check, 15000);
    return () => clearInterval(t);
  }, [loadDiskData]);

  // ── WebSocket — real Kafka events ────────────────────────────────────────────

  useEffect(() => {
    if (!backendOnline) return;
    let ws;
    let pingTimer;
    const connect = () => {
      ws = new WebSocket(`ws://localhost:8000/ws/detections`);
      ws.onopen = () => {
        setWsConnected(true);
        pingTimer = setInterval(() => { if (ws.readyState === 1) ws.send("ping"); }, 20000);
      };
      ws.onmessage = (e) => {
        try {
          const ev = JSON.parse(e.data);
          const cam = CAMERAS.find(c => c.id === ev.cameraId);
          const incident = {
            id:             `INC-WS-${Date.now()}`,
            cameraId:       ev.cameraId,
            cameraName:     cam?.name ?? ev.cameraId,
            cameraLocation: cam?.location ?? "",
            zone:           cam?.zone ?? "",
            incidentType:   ev.incidentType,
            confidence:     ev.confidence,
            detectedAt:     new Date(ev.capturedAt ?? Date.now()),
            status:         "OPEN",
            alertSent:      true,
          };

          // OBJECT = person detected → start/extend recording only, no alert
          if (ev.incidentType === "OBJECT") {
            recordClip(incident);
            return;
          }

          // FIGHT / FIRE / ACCIDENT → show alert only (face snapshot saved by backend on human detection)
          setIncidents(prev => [incident, ...prev.slice(0, 49)]);
          setAlertQueue(prev => [incident, ...prev.slice(0, 2)]);
          setTimeout(() => setAlertQueue(prev => prev.filter(a => a.id !== incident.id)), 4000);
        } catch {}
      };
      ws.onclose = () => {
        setWsConnected(false);
        clearInterval(pingTimer);
      };
    };
    connect();
    return () => { clearInterval(pingTimer); ws?.close(); };
  }, [backendOnline]); // eslint-disable-line

  // ── Load IndexedDB clips on mount ────────────────────────────────────────────

  useEffect(() => {
    getAllClips().then(clips => {
      setRecordings(clips.sort((a, b) => new Date(b.savedAt) - new Date(a.savedAt)));
      setSavedIncidentIds(new Set(clips.map(c => c.incidentId)));
    });
  }, []);

  // Keep refs in sync so recorder callbacks always see current values
  useEffect(() => { backendOnlineRef.current = backendOnline; }, [backendOnline]);
  useEffect(() => { viewCameraRef.current    = viewCamera;    }, [viewCamera]);

  // ── Snapshot save ─────────────────────────────────────────────────────────────

  const saveSnapshot = useCallback(async (incident) => {
    const imgEl = viewCameraRef.current?.id === incident.cameraId ? viewImgRef.current : imgRefs.current[incident.cameraId];
    const blob  = await captureSnapshot(imgEl, incident);
    if (!blob) return;
    try {
      await postSnapshotToBackend(blob, { cameraId: incident.cameraId, incidentType: incident.incidentType, incidentId: incident.id, confidence: incident.confidence });
      const res = await fetch(`${BACKEND_URL}/api/snapshots`);
      if (res.ok) setSnapshots(await res.json());
    } catch (e) {
      console.warn("Snapshot upload failed:", e);
    }
  }, []);

  // ── Stop server-side recording after 10s idle ────────────────────────────────

  const _stopRecording = useCallback(async (cameraId) => {
    const entry = recorderRegistry.current[cameraId];
    if (!entry) return;
    clearTimeout(entry.stopTimer);
    delete recorderRegistry.current[cameraId];
    setActiveRecordings(prev => { const s = new Set(prev); s.delete(cameraId); return s; });
    try {
      await fetch(`${BACKEND_URL}/api/record/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cameraId }),
      });
      // small delay so OpenCV finishes writing the file before we list it
      setTimeout(loadDiskData, 1500);
    } catch (e) { console.warn("Stop recording failed:", e); }
  }, [loadDiskData]);

  // ── Start/extend server-side recording on each detection ─────────────────────

  const recordClip = useCallback((incident) => {
    const { cameraId } = incident;
    const cam = LIVE_CAMERAS.find(c => c.id === cameraId);
    if (!cam) return;

    const reg = recorderRegistry.current;

    if (reg[cameraId]) {
      // Already recording — reset the 10s stop timer
      clearTimeout(reg[cameraId].stopTimer);
      reg[cameraId].stopTimer = setTimeout(() => _stopRecording(cameraId), 10000);
      return;
    }

    // Start server-side recording via backend
    fetch(`${BACKEND_URL}/api/record/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cameraId,
        streamUrl:    cam.ipUrl,
        incidentType: incident.incidentType,
        incidentId:   incident.id,
      }),
    }).catch(e => console.warn("Start recording failed:", e));

    reg[cameraId] = {
      stopTimer: setTimeout(() => _stopRecording(cameraId), 10000),
      meta: incident,
    };
    setActiveRecordings(prev => new Set([...prev, cameraId]));
  }, [_stopRecording]);


  const handleResolve = (id) => {
    setIncidents(prev => prev.map(i => i.id === id ? { ...i, status: "RESOLVED", resolvedAt: new Date() } : i));
  };

  const handleDeleteClip = async (clipId) => {
    await deleteClip(clipId);
    const all = await getAllClips();
    setRecordings(all.sort((a, b) => new Date(b.savedAt) - new Date(a.savedAt)));
    setSavedIncidentIds(new Set(all.map(c => c.incidentId)));
  };

  const openIncidents  = incidents.filter(i => i.status === "OPEN");
  const fightCount     = openIncidents.filter(i => i.incidentType === "FIGHT").length;
  const fireCount      = openIncidents.filter(i => i.incidentType === "FIRE").length;
  const accidentCount  = openIncidents.filter(i => i.incidentType === "ACCIDENT").length;

  const filtered = activeFilter === "ALL" ? incidents : incidents.filter(i => i.incidentType === activeFilter);

  // Merge IndexedDB + disk recordings (dedup by filename prefix)
  const allRecordings = [
    ...recordings,
    ...diskRecordings.filter(d => !recordings.some(r => r.incidentId && d.filename.includes(r.incidentId))),
  ];

  // Snapshot incident ids for badge display
  const snapIncidentIds = new Set(snapshots.map(s => { const parts = s.filename.split("_"); return parts[3]?.replace(".jpg","").replace(".png",""); }).filter(Boolean));

  return (
    <div style={{ minHeight: "100vh", background: "#020617", color: "#e2e8f0", fontFamily: "'Rajdhani', sans-serif", padding: 0 }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Rajdhani:wght@400;500;600;700&family=Space+Mono:wght@400;700&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-track { background: #0f172a; }
        ::-webkit-scrollbar-thumb { background: #334155; border-radius: 2px; }
        @keyframes pulse   { 0%,100% { opacity:1 }  50% { opacity:0.6 } }
        @keyframes blink   { 0%,100% { opacity:1 }  50% { opacity:0   } }
        @keyframes slideIn { from { transform:translateX(110%); opacity:0; } to { transform:translateX(0); opacity:1; } }
      `}</style>

      {/* View Mode overlay */}
      {viewCamera && (
        <ViewModeOverlay
          camera={viewCamera}
          incidents={incidents}
          imgRef={el => { viewImgRef.current = el; imgRefs.current[viewCamera.id] = el; }}
          isRecording={activeRecordings.has(viewCamera.id)}
          snapshots={snapshots}
          onClose={() => setViewCamera(null)}
        />
      )}

      {/* Alert toasts */}
      <div style={{ position: "fixed", top: 16, right: 16, zIndex: 1000, display: "flex", flexDirection: "column", gap: 8 }}>
        {alertQueue.map(alert => (
          <div key={alert.id} style={{
            background: INCIDENT_TYPES[alert.incidentType].bg,
            border:     `1px solid ${INCIDENT_TYPES[alert.incidentType].color}`,
            borderRadius: 8, padding: "10px 16px",
            display: "flex", alignItems: "center", gap: 10,
            minWidth: 280, animation: "slideIn 0.3s ease",
            boxShadow: `0 4px 20px ${INCIDENT_TYPES[alert.incidentType].color}44`,
          }}>
            <span style={{ fontSize: 24 }}>{INCIDENT_TYPES[alert.incidentType].icon}</span>
            <div>
              <div style={{ color: INCIDENT_TYPES[alert.incidentType].color, fontWeight: 700, fontSize: 13, fontFamily: "'Space Mono', monospace" }}>
                🚨 {INCIDENT_TYPES[alert.incidentType].label.toUpperCase()} DETECTED
              </div>
              <div style={{ color: "#94a3b8", fontSize: 11 }}>
                {alert.cameraName} · {alert.zone} · {Math.round(alert.confidence * 100)}% conf
              </div>
              <div style={{ color: "#38bdf8", fontSize: 10, marginTop: 2, fontFamily: "'Space Mono', monospace" }}>
                ● Recording → {backendOnline ? "disk + browser" : "browser"}
                {(alert.incidentType === "FIGHT" || alert.incidentType === "FIRE") && backendOnline && " · snapshot saved"}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Header */}
      <div style={{ background: "#0a0f1e", borderBottom: "1px solid #1e293b", padding: "12px 24px", display: "flex", alignItems: "center", justifyContent: "space-between", position: "sticky", top: 0, zIndex: 100 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 36, height: 36, borderRadius: 8, background: "linear-gradient(135deg, #1e40af, #7c3aed)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18 }}>👁</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 16, letterSpacing: 1, fontFamily: "'Space Mono', monospace" }}>
              VIGILANCE <span style={{ color: "#3b82f6" }}>AI</span>
            </div>
            <div style={{ color: "#475569", fontSize: 10 }}>Real-time Object Activity Detection System</div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          {/* Backend status */}
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <div style={{ width: 6, height: 6, borderRadius: "50%", background: backendOnline ? "#22c55e" : "#ef4444" }} />
            <span style={{ color: backendOnline ? "#22c55e" : "#ef4444", fontSize: 10, fontFamily: "'Space Mono', monospace" }}>
              {backendOnline ? "BACKEND" : "NO BACKEND"}
            </span>
          </div>
          {wsConnected && (
            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#38bdf8", animation: "blink 2s step-end infinite" }} />
              <span style={{ color: "#38bdf8", fontSize: 10, fontFamily: "'Space Mono', monospace" }}>KAFKA LIVE</span>
            </div>
          )}
          <div style={{ color: "#334155", fontSize: 18 }}>|</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#22c55e", animation: "blink 2s step-end infinite" }} />
            <span style={{ color: "#22c55e", fontSize: 11, fontFamily: "'Space Mono', monospace" }}>
              {LIVE_CAMERAS.length} FEEDS LIVE
            </span>
          </div>
          {activeRecordings.size > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#ef4444", animation: "blink 0.5s step-end infinite" }} />
              <span style={{ color: "#ef4444", fontSize: 11, fontFamily: "'Space Mono', monospace" }}>{activeRecordings.size} RECORDING</span>
            </div>
          )}
          {openIncidents.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, animation: "pulse 2s ease-in-out infinite" }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: "#f97316" }} />
              <span style={{ color: "#f97316", fontSize: 11, fontFamily: "'Space Mono', monospace" }}>
                {openIncidents.length} ACTIVE ALERT{openIncidents.length > 1 ? "S" : ""}
              </span>
            </div>
          )}
        </div>
      </div>

      <div style={{ padding: "16px 24px", display: "flex", flexDirection: "column", gap: 16 }}>

        {/* Stats */}
        <div style={{ display: "flex", gap: 10 }}>
          <StatCard label="OPEN INCIDENTS"   value={openIncidents.length}  sub="Requires attention" color="#ef4444" icon="⚠️" />
          <StatCard label="FIGHT ALERTS"     value={fightCount}            sub="Active"             color="#ef4444" icon="⚔️" />
          <StatCard label="FIRE ALERTS"      value={fireCount}             sub="Active"             color="#f97316" icon="🔥" />
          <StatCard label="ACCIDENT ALERTS"  value={accidentCount}         sub="Active"             color="#eab308" icon="💥" />
          <StatCard label="CLIPS STORED"     value={allRecordings.length}  sub="Browser + disk"     color="#38bdf8" icon="🎬" />
          <StatCard label="SNAPSHOTS"        value={snapshots.length}      sub="Fight/Fire images"  color="#f97316" icon="📸" />
        </div>

        {/* Tabs */}
        <div style={{ display: "flex", gap: 2, background: "#0f172a", padding: 4, borderRadius: 8, border: "1px solid #1e293b", width: "fit-content" }}>
          {[
            { key: "live",       label: "📡 LIVE FEEDS"                                                      },
            { key: "incidents",  label: "📋 INCIDENTS"                                                       },
            { key: "recordings", label: `🎬 RECORDINGS${allRecordings.length ? ` (${allRecordings.length})` : ""}` },
            { key: "snapshots",  label: `📸 SNAPSHOTS${snapshots.length ? ` (${snapshots.length})` : ""}`    },
          ].map(({ key, label }) => (
            <button key={key} onClick={() => setTab(key)} style={{
              padding: "6px 16px", borderRadius: 6, border: "none",
              background: tab === key ? "#1e40af" : "transparent",
              color: tab === key ? "#fff" : "#64748b",
              fontSize: 12, cursor: "pointer", fontFamily: "'Space Mono', monospace", letterSpacing: 0.5, transition: "all 0.15s",
            }}>
              {label}
            </button>
          ))}
        </div>

        {/* Live feeds */}
        {tab === "live" && (
          <div>
            <div style={{ color: "#64748b", fontSize: 11, marginBottom: 10, fontFamily: "'Space Mono', monospace" }}>
              CAMERA FEEDS — {LIVE_CAMERAS.length} CONFIGURED · CLICK TO ENTER VIEW MODE
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(480px, 1fr))", gap: 14 }}>
              {LIVE_CAMERAS.map(cam => (
                <CameraFeed
                  key={cam.id}
                  camera={cam}
                  incidents={incidents}
                  imgRef={el => { imgRefs.current[cam.id] = el; }}
                  isRecording={activeRecordings.has(cam.id)}
                  onClick={() => setViewCamera(cam)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Incidents */}
        {tab === "incidents" && (
          <div>
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              {["ALL", "FIGHT", "FIRE", "ACCIDENT"].map(f => (
                <button key={f} onClick={() => setActiveFilter(f)} style={{
                  padding: "5px 12px", borderRadius: 4,
                  background: activeFilter === f ? (f === "ALL" ? "#1e40af" : INCIDENT_TYPES[f]?.bg ?? "#1e40af") : "#0f172a",
                  color:      activeFilter === f ? (f === "ALL" ? "#93c5fd" : INCIDENT_TYPES[f]?.color ?? "#fff") : "#475569",
                  border:     activeFilter === f ? `1px solid ${f === "ALL" ? "#1d4ed8" : INCIDENT_TYPES[f]?.color ?? "#1d4ed8"}` : "1px solid #1e293b",
                  fontSize: 11, cursor: "pointer", fontFamily: "'Space Mono', monospace", transition: "all 0.15s",
                }}>
                  {f === "ALL" ? "ALL" : `${INCIDENT_TYPES[f].icon} ${f}`}
                  <span style={{ marginLeft: 4, opacity: 0.7 }}>
                    ({f === "ALL" ? incidents.length : incidents.filter(i => i.incidentType === f).length})
                  </span>
                </button>
              ))}
            </div>
            <div style={{ maxHeight: "60vh", overflowY: "auto" }}>
              {filtered.map(incident => (
                <IncidentRow
                  key={incident.id}
                  incident={incident}
                  onResolve={handleResolve}
                  hasClip={savedIncidentIds.has(incident.id)}
                  hasSnapshot={snapIncidentIds.has(incident.id)}
                />
              ))}
              {filtered.length === 0 && (
                <div style={{ textAlign: "center", color: "#334155", padding: 40, fontFamily: "'Space Mono', monospace", fontSize: 12 }}>NO INCIDENTS FOUND</div>
              )}
            </div>
          </div>
        )}

        {/* Recordings */}
        {tab === "recordings" && (
          <RecordingViewer
            recordings={allRecordings}
            selectedIdx={Math.min(selectedRecIdx, Math.max(0, allRecordings.length - 1))}
            onSelect={setSelectedRecIdx}
            onDelete={handleDeleteClip}
            backendOnline={backendOnline}
            diskCount={diskRecordings.length}
          />
        )}

        {/* Snapshots */}
        {tab === "snapshots" && (
          <div>
            <div style={{ color: "#64748b", fontSize: 11, marginBottom: 12, fontFamily: "'Space Mono', monospace" }}>
              FACE SNAPSHOTS — {snapshots.length} IMAGES · CAPTURED ON HUMAN DETECTION · SAVED TO DISK
            </div>
            {!backendOnline && (
              <div style={{ background: "#431407", border: "1px solid #f9731644", borderRadius: 6, padding: "8px 14px", marginBottom: 12, fontSize: 11, color: "#f97316", fontFamily: "'Space Mono', monospace" }}>
                ⚠ Backend offline — snapshots require the backend server. Run: <code>bash backend/run.sh</code>
              </div>
            )}
            {snapshots.length === 0 ? (
              <div style={{ textAlign: "center", color: "#334155", padding: 60, fontFamily: "'Space Mono', monospace", fontSize: 12 }}>
                NO SNAPSHOTS YET — FACE AUTOMATICALLY CAPTURED WHEN A HUMAN IS DETECTED
              </div>
            ) : (
              <div style={{ maxHeight: "70vh", overflowY: "auto" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, 130px)", gap: 8 }}>
                  {snapshots.map(snap => (
                    <SnapshotThumb key={snap.filename} snap={snap} />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

      </div>
    </div>
  );
}
