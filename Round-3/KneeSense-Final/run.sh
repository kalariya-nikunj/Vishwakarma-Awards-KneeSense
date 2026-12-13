#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
if (( $# > 1 )) || { (( $# == 1 )) && [[ $1 != --ask-ai-key ]]; }; then
  printf 'Usage: %s [--ask-ai-key]\n' "$0" >&2
  exit 2
fi
if [[ ! -x .venv/bin/python ]]; then
  python3 -m venv .venv
fi
if ! .venv/bin/python -c 'import fastapi, uvicorn, bleak, av, cv2, mediapipe, vqf, google.cloud.firestore, httpx' >/dev/null 2>&1; then
  .venv/bin/python -m ensurepip --upgrade >/dev/null
  .venv/bin/python -m pip install -r requirements.lock
fi
if [[ ! -f frontend/dist/index.html ]]; then
  (cd frontend && npm ci && npm run build)
fi
if (( $# == 1 )); then
  if [[ ! -t 0 ]]; then
    printf 'Open a local terminal to enter your API key privately.\n' >&2
    exit 2
  fi
  if ! IFS= read -r -s -p 'OpenAI API key (hidden): ' OPENAI_API_KEY; then
    printf '\nNo key entered.\n' >&2
    exit 2
  fi
  printf '\n' >&2
  if [[ -z ${OPENAI_API_KEY//[[:space:]]/} ]]; then
    printf 'An API key is required for --ask-ai-key.\n' >&2
    exit 2
  fi
  export OPENAI_API_KEY
  if .venv/bin/python -m backend.ai_key; then
    printf 'AI is enabled for the running KneeSense app. Refresh Reports on this laptop.\n'
    exit 0
  elif [[ $? != 3 ]]; then
    printf 'Could not enable AI in the running workspace. Try the hidden prompt again.\n' >&2
    exit 2
  fi
fi
port="${KNEESENSE_PORT:-8765}"
printf 'Open http://127.0.0.1:%s on this laptop. Press Ctrl+C to stop.\n' "$port"
exec .venv/bin/python -m uvicorn backend.app:create_app --factory --host 127.0.0.1 --port "$port" --no-access-log
