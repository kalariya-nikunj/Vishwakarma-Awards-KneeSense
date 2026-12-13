#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
if [[ ! -x .venv/bin/python ]]; then
  python3 -m venv .venv
fi
if ! .venv/bin/python -c 'import fastapi, uvicorn, bleak, av, cv2, vqf, google.cloud.firestore, httpx' >/dev/null 2>&1; then
  .venv/bin/python -m ensurepip --upgrade >/dev/null
  .venv/bin/python -m pip install -r requirements.lock
fi
if [[ ! -f frontend/dist/index.html ]]; then
  (cd frontend && npm ci && npm run build)
fi
port="${KNEESENSE_PORT:-8765}"
printf 'Open http://127.0.0.1:%s on this laptop. Press Ctrl+C to stop.\n' "$port"
exec .venv/bin/python -m uvicorn backend.app:create_app --factory --host 127.0.0.1 --port "$port" --no-access-log
