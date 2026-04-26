#!/usr/bin/env bash
set -e
pip install -r "$(dirname "$0")/requirements.txt" --quiet
python "$(dirname "$0")/server.py"
