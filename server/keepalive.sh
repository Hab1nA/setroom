#!/usr/bin/env bash
# Keep the setroom API alive on violet (Debian chroot / Android, no systemd).
# Install: copy server/, migrations/ and setroom.env to ~/setroom/, then add
#   * * * * * /home/xkz/setroom/keepalive.sh >/dev/null 2>&1
# to ~/.crontab (supercronic reloads on save).
set -euo pipefail
export PATH="/usr/local/bin:/usr/bin:/bin"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$APP_DIR/setroom.env"
PID_FILE="$APP_DIR/data/setroom.pid"
LOG_FILE="$APP_DIR/data/setroom.log"
ENTRY="$APP_DIR/server/server.mjs"

if [ ! -f "$ENV_FILE" ]; then
  echo "missing $ENV_FILE" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

PORT="${PORT:-8790}"
if curl -sS --max-time 3 "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
  exit 0
fi

if pgrep -f "$ENTRY" >/dev/null 2>&1; then
  pkill -9 -f "$ENTRY" || true
  sleep 1
fi

mkdir -p "$APP_DIR/data"
if [ -f "$LOG_FILE" ] && [ "$(stat -c%s "$LOG_FILE")" -gt 5242880 ]; then
  mv "$LOG_FILE" "$LOG_FILE.1"
fi

cd "$APP_DIR"
NODE_BIN="$(command -v node)"
nohup "$NODE_BIN" --disable-warning=ExperimentalWarning "$ENTRY" >> "$LOG_FILE" 2>&1 &
echo $! > "$PID_FILE"
