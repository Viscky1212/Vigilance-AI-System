# Surveillance AI System

Real-time AI/ML-powered activity detection system for webcam/CCTV feeds.

## Detects
- ⚔️ **Fight** — person-to-person violence
- 🔥 **Fire** — flames and smoke
- 💥 **Accident** — falls, collisions

## Stack
- **AI Inference**: Python, YOLOv8, MViT/SlowFast, PyTorch
- **Backend**: Java 21, Spring Boot 3.3, PostgreSQL, Kafka
- **Frontend**: React 18, SSE live feed
- **Infra**: Docker Compose, Prometheus, Grafana, MinIO (S3)

## Quick Start

```bash
cd docker
docker-compose up -d
```

Services:
- API: http://localhost:8080
- Dashboard: http://localhost:3000
- Grafana: http://localhost:3000 (admin/admin)
- Prometheus: http://localhost:9090
- MinIO Console: http://localhost:9001

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | /api/v1/cameras | List all cameras |
| POST | /api/v1/cameras | Register a camera |
| GET | /api/v1/incidents | List incidents |
| GET | /api/v1/incidents/camera/{id} | Camera incidents |
| PATCH | /api/v1/incidents/{id}/resolve | Resolve incident |
| GET | /api/v1/live/incidents | SSE live stream |
| GET | /actuator/prometheus | Metrics |
| GET | /actuator/health | Health check |

## Architecture
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for complete HLD/LLD.

## Configuration
All config in `detection-service/src/main/resources/application.yml`.
Key env vars:
- `DB_URL`, `DB_USER`, `DB_PASS`
- `KAFKA_BROKERS`
- `ALERT_EMAIL_ENABLED`, `ALERT_EMAIL_TO`
- `S3_BUCKET`, `AWS_REGION`

## Detection Thresholds (per camera)
- Fight: 0.75 (configurable)
- Fire: 0.80 (configurable)
- Accident: 0.70 (configurable)
- Debounce: 3 consecutive frames required to confirm

## Tests
```bash
cd detection-service
mvn test
```
# Vigilance-AI-System
