#!/usr/bin/env bash
# Install Zorr Hub on a Debian/Ubuntu VPS into /opt/zorr-hub.
set -euo pipefail

APP_DIR=/opt/zorr-hub
SRC_DIR=$(cd "$(dirname "$0")/.." && pwd)

# The systemd unit runs as an unprivileged dedicated user.
if ! id -u zorr >/dev/null 2>&1; then
  sudo useradd --system --user-group --home-dir "$APP_DIR" --shell /usr/sbin/nologin zorr
fi

sudo mkdir -p "$APP_DIR"
sudo rsync -a --delete \
  --exclude node_modules --exclude .venv --exclude var --exclude .env --exclude .git \
  "$SRC_DIR"/ "$APP_DIR"/
sudo chown -R "$(id -u):$(id -g)" "$APP_DIR"
cd "$APP_DIR"

# Node dependencies + static build (snapshot build is enough for the VPS;
# use `npm run build` when live extraction dependencies are available).
npm ci --no-audit --no-fund
npm run build:static

# Python environment.
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r bot/requirements.lock

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Edit $APP_DIR/.env (DISCORD_TOKEN, CHANNEL_IDS, API_TOKEN), then re-run."
  exit 0
fi

# Refuse to install a unit that would restart forever on placeholder secrets.
if ! grep -Eq '^DISCORD_TOKEN=.+' .env || ! grep -Eq '^CHANNEL_IDS=.+' .env || ! grep -Eq '^API_TOKEN=.+' .env; then
  echo "Please fill DISCORD_TOKEN, CHANNEL_IDS and API_TOKEN in $APP_DIR/.env, then re-run."
  exit 1
fi

sudo chown -R zorr:zorr "$APP_DIR"
sudo cp deploy/zorr-hub.service.template /etc/systemd/system/zorr-hub.service
sudo systemctl daemon-reload
sudo systemctl enable --now zorr-hub
sudo systemctl is-active --quiet zorr-hub || {
  sudo systemctl status zorr-hub --no-pager || true
  echo "zorr-hub failed to start; check: journalctl -u zorr-hub -n 80 --no-pager"
  exit 1
}
sudo systemctl status zorr-hub --no-pager
