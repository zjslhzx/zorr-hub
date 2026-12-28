#!/usr/bin/env bash
# Install Zorr Hub on a Debian/Ubuntu VPS into /opt/zorr-hub.
set -euo pipefail

APP_DIR=/opt/zorr-hub
SRC_DIR=$(cd "$(dirname "$0")/.." && pwd)

sudo mkdir -p "$APP_DIR"
sudo rsync -a --delete \
  --exclude node_modules --exclude .venv --exclude var --exclude .env --exclude .git \
  "$SRC_DIR"/ "$APP_DIR"/
sudo chown -R "$(id -u):$(id -g)" "$APP_DIR"
cd "$APP_DIR"

# Node dependencies + static build.
npm ci --no-audit --no-fund
npm run build

# Python environment.
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r bot/requirements.txt

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Edit $APP_DIR/.env (DISCORD_TOKEN, CHANNEL_IDS, API_TOKEN), then re-run."
  exit 0
fi

sudo cp deploy/zorr-hub.service.template /etc/systemd/system/zorr-hub.service
sudo systemctl daemon-reload
sudo systemctl enable --now zorr-hub
sudo systemctl status zorr-hub --no-pager
