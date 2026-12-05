#!/usr/bin/env bash
# Bharat Workplace Engine — Linux installer (Debian/Ubuntu, RHEL/Fedora, Alpine, Arch).
# Installs Node 22 if missing, deploys to /opt/bwe, creates a dedicated user and
# a systemd service. Run as root:  sudo bash deploy/linux/install.sh
set -euo pipefail

APP_DIR=/opt/bwe
DATA_DIR=/var/lib/bwe
CONF_DIR=/etc/bwe
SERVICE_USER=bwe
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root: sudo bash $0" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1 || [ "$(node -e 'console.log(parseInt(process.versions.node))')" -lt 20 ]; then
  echo "==> Installing Node.js 22"
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -y && apt-get install -y curl ca-certificates
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1; then
    dnf module -y reset nodejs || true
    dnf module -y enable nodejs:22 || true
    dnf install -y nodejs
  elif command -v yum >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
    yum install -y nodejs
  elif command -v apk >/dev/null 2>&1; then
    apk add --no-cache nodejs npm
  elif command -v pacman >/dev/null 2>&1; then
    pacman -Sy --noconfirm nodejs npm
  else
    echo "No supported package manager found. Install Node.js >= 20 manually." >&2
    exit 1
  fi
fi
echo "==> Node $(node --version)"

echo "==> Creating service user and directories"
id -u "$SERVICE_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
mkdir -p "$APP_DIR" "$DATA_DIR" "$CONF_DIR"

echo "==> Deploying application to $APP_DIR"
rsync -a --delete --exclude node_modules --exclude data --exclude .git "$SRC_DIR/" "$APP_DIR/"
cd "$APP_DIR"
if [ -f package-lock.json ]; then
  sudo -u "$SERVICE_USER" npm ci --omit=dev || npm ci --omit=dev
fi

echo "==> Writing config template $CONF_DIR/bwe.env"
if [ ! -f "$CONF_DIR/bwe.env" ]; then
  cat > "$CONF_DIR/bwe.env" <<EOF
# Bharat Workplace Engine configuration (KEY=VALUE, one per line)
# BWE_PORT=8787
# BWE_ALLOW_REGISTRATION=false   # set after creating the first admin account
# BWE_RATE_MAX=300               # API requests per IP per minute
# BWE_RATE_MAX_AUTH=10           # login/register/OAuth-callback per IP per minute
# BWE_BACKUP_INTERVAL_MS=21600000 # store backup every 6 h (0 disables)
# BWE_BACKUP_KEEP=10             # rotating backups kept in /var/lib/bwe/backups
# OLLAMA_URL=http://127.0.0.1:11434
# OLLAMA_MODEL=llama3.2
# LLM_BASE_URL=http://127.0.0.1:4000/v1
# LLM_API_KEY=
# LLM_MODEL=
# DOCLING_URL=http://127.0.0.1:5001
# OAUTH_ISSUER=https://idp.example.com
# OAUTH_CLIENT_ID=bwe
# OAUTH_CLIENT_SECRET=
# MATRIX_HOMESERVER=https://matrix.example.org
# MATRIX_ACCESS_TOKEN=
# MATRIX_ROOM_ID=
# CHATWOOT_BASE_URL=https://app.chatwoot.com
# CHATWOOT_API_TOKEN=
# CHATWOOT_ACCOUNT_ID=1
# MATTERMOST_URL=https://mattermost.example.com
# MATTERMOST_TOKEN=
# MATTERMOST_CHANNEL_ID=
# SILVERBULLET_URL=http://127.0.0.1:3000
# SILVERBULLET_TOKEN=
# BWE_RSS_FEEDS=https://example.com/feed.xml
# BWE_WEBHOOK_URL=http://127.0.0.1:5678/webhook/bwe
EOF
fi
chown -R root:"$SERVICE_USER" "$CONF_DIR"
chmod 640 "$CONF_DIR/bwe.env"
chown -R "$SERVICE_USER:$SERVICE_USER" "$DATA_DIR" "$APP_DIR"

echo "==> Installing systemd service"
sed "s|/usr/bin/node|$(command -v node)|" "$APP_DIR/deploy/systemd/bwe.service" > /etc/systemd/system/bwe.service
systemctl daemon-reload
systemctl enable --now bwe

sleep 1
systemctl --no-pager status bwe | head -12 || true

cat <<EOF

==> Deployed.
  Service:   systemctl {status,restart,stop} bwe
  App:       http://<this-host>:8787
  Data:      $DATA_DIR (back this up — it holds the JSON store)
  Config:    $CONF_DIR/bwe.env (edit, then: systemctl restart bwe)
  Logs:      journalctl -u bwe -f

Next steps:
  1. Open the app, register the first account (becomes admin).
  2. Set BWE_ALLOW_REGISTRATION=false in $CONF_DIR/bwe.env, restart.
  3. Put a TLS reverse proxy (nginx/caddy) in front for anything beyond localhost.
EOF
