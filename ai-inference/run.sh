#!/usr/bin/env bash
set -a
source "$(dirname "$0")/.env"
set +a

pip install -r "$(dirname "$0")/requirements.txt" --quiet

python "$(dirname "$0")/inference_worker.py"
