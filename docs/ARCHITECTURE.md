# Surveillance AI System — Architecture Documentation

## System Overview
Real-time AI-powered object activity detection system that monitors webcam/CCTV feeds
and detects: FIGHT, FIRE, ACCIDENT using YOLOv8 + SlowFast temporal models.

## HLD Components

### 1. Camera Layer
- Supports: RTSP, WebRTC, IP cameras, USB webcams
- Frame extraction via FFmpeg at 5 fps (sufficient for detection)

### 2. Stream Ingestion Service
- Decodes RTSP streams → JPEG frames
- Publishes to Kafka topic: `camera.frames`
- Handles camera disconnection with heartbeat monitoring

### 3. AI Inference Service (Python)
- YOLOv8-X: Single-frame fire/person spatial detection
- MViT/SlowFast: 16-frame temporal action classification
- Fusion: YOLO spatial + temporal model → weighted confidence
- Publishes to Kafka topic: `detection.events`

### 4. Event Processor (Java/Spring Boot)
- Consumes detection events
- Debounce: 3 consecutive frames of same class = confirmed incident
- Deduplication: prevents duplicate alerts for same ongoing incident
- Persists to PostgreSQL, alerts via Email/Webhook

### 5. Alert Service
- Composite pattern: Email + Webhook + SMS (extensible)
- Alert log per incident per channel

### 6. Storage Service
- Video clips saved to S3/MinIO
- Thumbnails per incident

### 7. Dashboard (React)
- Live camera feed grid with incident overlays
- SSE-based real-time incident stream
- Incident list with resolve workflow
- Analytics and stats

## Data Flow
1. Camera → RTSP stream → Frame Extractor
2. JPEG frames → Kafka `camera.frames`
3. AI Inference consumes frames
4. YOLOv8 detects fire/persons (single frame, fast path)
5. SlowFast classifies fight/accident (16-frame window)
6. Detection events → Kafka `detection.events`
7. Event Processor: debounce → confirm → alert
8. Confirmed incident → PostgreSQL + S3 + Alert
9. Dashboard shows live via SSE

## AI Model Stack
| Incident | Model | Approach | Latency |
|----------|-------|----------|---------|
| Fire | YOLOv8-X | Single frame spatial | ~50ms/frame |
| Fight | MViT/SlowFast | 16-frame temporal | ~200ms/window |
| Accident | MViT/SlowFast | 16-frame temporal | ~200ms/window |

## Scalability
- AI Inference: horizontal GPU pods via K8s
- Event Processor: 10 Kafka consumer threads per instance
- DB: Read replicas for dashboard queries
- Camera Sharding: by zone/building

## Fault Tolerance
- Kafka: manual ack + DLT after 3 retries
- Circuit Breaker: Resilience4j on alert channels
- Camera offline detection: heartbeat every 30s
- Optimistic locking on Incident entity (version column)

## Performance Targets
- Detection latency: < 500ms (frame → alert)
- False positive rate: < 5% (3-frame debounce)
- Model accuracy: ≥ 92% mAP
- Camera capacity: 100+ concurrent feeds

## Monitoring Metrics
| Metric | Name | Alert Threshold |
|--------|------|-----------------|
| Incidents/min | incidents_created_total | > 10/min same camera |
| Processing latency | detection_event_process_seconds | p99 > 500ms |
| Kafka lag | kafka_consumer_lag | > 1000 messages |
| Active cameras | active_camera_feeds | < expected count |

## Real-World References
- Flipkart: YOLO-based warehouse fire/intrusion detection
- Amazon: Worker safety fall detection with pose estimation
- Indian Railways: Fight/crowd detection on platform cameras
- Razorpay: Fire detection integrated with BMS via webhook
