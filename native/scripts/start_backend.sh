#!/usr/bin/env bash
set -euo pipefail

# Start the local FastAPI core on the loopback interface, then wire up Tailscale
# Serve/Funnel on the host machine.
# If Serve is disabled on the tailnet, Tailscale will return the admin enable URL.

if ! command -v uvicorn >/dev/null 2>&1; then
  echo "uvicorn is not installed or not on PATH."
  echo "Install the core dependencies first, then retry."
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CORE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "Starting FastAPI core on http://127.0.0.1:8000 ..."
cd "${CORE_DIR}"
uvicorn api.routes:app --host 127.0.0.1 --port 8000 >/tmp/echo-sound-lab-core-uvicorn.log 2>&1 &
UVICORN_PID=$!

cleanup() {
  if kill -0 "${UVICORN_PID}" >/dev/null 2>&1; then
    kill "${UVICORN_PID}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

echo "Checking Tailscale status ..."
tailscale status || true

echo "Configuring Tailscale Serve on port 8000 ..."
if ! tailscale serve --bg 8000; then
  echo "Tailscale Serve is not enabled on this tailnet."
  echo "Use the admin link printed by Tailscale to enable Serve, then re-run this script."
  exit 1
fi

echo "Enabling Tailscale Funnel on port 8000 ..."
if ! tailscale funnel --bg 8000; then
  echo "Tailscale Funnel could not be enabled."
  echo "Once Serve is enabled in the tailnet admin, re-run: tailscale funnel 8000"
  exit 1
fi

echo "Tailscale Serve/Funnel configured."
echo "Get the stable URL with: tailscale serve status"
wait "${UVICORN_PID}"
