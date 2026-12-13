#!/usr/bin/env bash
# Stem & Remix Studio launcher for macOS and Linux. First run installs everything (all free); later runs just start.
set -e
cd "$(dirname "$0")"
PORT="${STEM_STUDIO_PORT:-8796}"

say() { printf "\n\033[1;36m▶ %s\033[0m\n" "$1"; }

# ---- system tools (free): ffmpeg required, Rubber Band optional for better stretching
if [[ "$(uname)" == "Darwin" ]]; then
  if ! command -v brew >/dev/null 2>&1; then
    echo "Homebrew is needed to install ffmpeg. Install it from https://brew.sh then run this again."
    exit 1
  fi
  command -v ffmpeg >/dev/null 2>&1 || { say "Installing ffmpeg (free)"; brew install ffmpeg; }
  command -v rubberband >/dev/null 2>&1 || { say "Installing Rubber Band (free)"; brew install rubberband || true; }
else
  if ! command -v ffmpeg >/dev/null 2>&1; then
    say "Installing ffmpeg and Rubber Band (free)"
    sudo apt-get update && sudo apt-get install -y ffmpeg rubberband-cli || {
      echo "Please install ffmpeg with your package manager, then run this again."; exit 1; }
  fi
fi

# ---- pick a Python between 3.10 and 3.13 (PyTorch doesn't support newer yet)
PY=""
for c in python3.12 python3.11 python3.13 python3.10 python3; do
  if command -v "$c" >/dev/null 2>&1; then
    v=$("$c" -c 'import sys;print(sys.version_info[0]*100+sys.version_info[1])')
    if [[ $v -ge 310 && $v -le 313 ]]; then PY="$c"; break; fi
  fi
done
if [[ -z "$PY" ]]; then
  if [[ "$(uname)" == "Darwin" ]]; then
    say "Installing Python 3.12 (free)"; brew install python@3.12; PY="$(brew --prefix)/bin/python3.12"
  else
    echo "Please install Python 3.12 (sudo apt install python3.12 python3.12-venv), then run this again."; exit 1
  fi
fi

# ---- one-time setup
if [[ ! -f .venv/.ready ]]; then
  say "First-time setup — this downloads ~1–2 GB and takes a few minutes"
  "$PY" -m venv .venv
  .venv/bin/python -m pip install --upgrade pip
  .venv/bin/pip install -r requirements.txt
  # Spotify's Basic Pitch (audio→MIDI). --no-deps skips TensorFlow; it runs on ONNX instead.
  .venv/bin/pip install --no-deps "basic-pitch==0.4.0"
  say "Downloading the stem-splitting AI models (one time)"
  .venv/bin/python -c "from demucs.pretrained import get_model; get_model('htdemucs'); get_model('htdemucs_6s')"
  touch .venv/.ready
  cp requirements.txt .venv/requirements.installed
fi

# ---- after an update (git pull), install anything new
if ! cmp -s requirements.txt .venv/requirements.installed; then
  say "Installing new parts from the update"
  .venv/bin/pip install -r requirements.txt
  cp requirements.txt .venv/requirements.installed
fi

say "Stem & Remix Studio running at http://localhost:$PORT  (press Ctrl+C to stop)"
( sleep 2; if [[ "$(uname)" == "Darwin" ]]; then open "http://localhost:$PORT"; else xdg-open "http://localhost:$PORT" >/dev/null 2>&1 || true; fi ) &
exec .venv/bin/python -m uvicorn server.app:app --host 127.0.0.1 --port "$PORT"
