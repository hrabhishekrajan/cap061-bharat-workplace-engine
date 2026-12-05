# Deploying Bharat Workplace Engine

The engine is a zero-framework Node.js app (>= 20, built on 22): `node server/index.js`.
There is no build step, no database server, and no external service requirement —
everything is optional. State lives in a single JSON file (`bwe-store.json`) inside the
data directory, which makes backup and upgrade trivial.

Pick one path per OS:

| OS | Fastest path | Recommended for a team |
|---|---|---|
| Linux | `node server/index.js` | systemd via `deploy/linux/install.sh` |
| Linux (containers) | `docker compose -f deploy/docker-compose.yml up -d --build` | same, with TLS proxy |
| Windows | `deploy\windows\start-bwe.bat` | `install-task.ps1` (Task Scheduler service) |
| Windows (containers) | Docker Desktop + compose above | same |
| macOS | `node server/index.js` | launchd snippet below |

---

## Linux

### Option A — systemd installer (recommended)

Run as root from a clone of this repository:

```bash
sudo bash deploy/linux/install.sh
```

The installer:

1. installs Node.js 22 if missing (apt / dnf / yum / apk / pacman),
2. creates a dedicated `bwe` system user,
3. installs the app to `/opt/bwe` with production dependencies only
   (`npm ci --omit=dev`),
4. writes a commented config template to `/etc/bwe/bwe.env` (mode 640),
5. installs and starts the hardened systemd unit from
   `deploy/systemd/bwe.service`, listening on `0.0.0.0:8787` with data in
   `/var/lib/bwe`.

Then:

```bash
sudo systemctl status bwe
sudo journalctl -u bwe -f
```

**First-run hardening (do this immediately):**

1. Open `http://<server>:8787/`, register the first account (it becomes the admin).
2. Edit `/etc/bwe/bwe.env`, set `BWE_ALLOW_REGISTRATION=false`, then
   `sudo systemctl restart bwe`. Registration is now closed.
3. Put the engine behind TLS (see [Reverse proxy](#reverse-proxy-tls) below) before
   exposing it beyond localhost/LAN.
4. If you use OIDC SSO, set the IdP redirect URI to
   `https://<public-url>/api/auth/oauth/callback`.

The unit runs with `NoNewPrivileges`, `ProtectSystem=strict`, `PrivateTmp`, and
write access limited to `/var/lib/bwe`.

### Option B — Docker

```bash
docker build -t bwe .
docker run -d --name bwe -p 8080:8080 -v bwe-data:/data bwe
```

Or with the compose file (includes optional commented Ollama and Docling
sidecars):

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

The image is `node:22-alpine`, listens on `8080`, stores state in the `/data`
volume, and self-reports health on `GET /.well-known/agent.json`.

Upgrading:

```bash
git pull
docker compose -f deploy/docker-compose.yml up -d --build
```

State survives upgrades — it lives in the `bwe-data` volume.

---

## Windows

### Option A — double-click launcher (simplest)

Double-click `deploy\windows\start-bwe.bat` (or run the `.ps1` from a terminal).
It checks for Node >= 20, runs `npm ci` on first use, stores data under
`%ProgramData%\bwe\data`, and serves at `http://127.0.0.1:8787` in a foreground
console. Close the window to stop.

### Option B — background "service" via Task Scheduler (recommended)

From an **elevated** PowerShell, at the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-task.ps1
```

This registers a Scheduled Task named **BharatWorkplaceEngine** that starts at
boot and at logon, restarts on failure (10 retries, 1-minute interval), runs
with no time limit, and logs to `%ProgramData%\bwe\bwe.log`.

Manage it with:

```powershell
Get-ScheduledTask BharatWorkplaceEngine
Start-ScheduledTask BharatWorkplaceEngine
Stop-ScheduledTask BharatWorkplaceEngine
Unregister-ScheduledTask BharatWorkplaceEngine -Confirm:$false   # remove
Get-Content $env:ProgramData\bwe\bwe.log -Tail 50                # logs
```

Task Scheduler is used instead of a third-party service wrapper to keep the
deployment dependency-free. If you prefer a true Windows service, wrap the same
scripts with [NSSM](https://nssm.cc/) or WinSW:

```powershell
nssm install BWE "C:\Program Files\nodejs\node.exe" "server\index.js"
nssm set BWE AppDirectory <repo-root>
nssm set BWE AppEnvironmentExtra BWE_DATA_DIR=C:\ProgramData\bwe\data BWE_HOST=127.0.0.1 BWE_PORT=8787
nssm start BWE
```

### Option C — Docker Desktop

Install Docker Desktop, then use the compose path from the Linux section above.

### First-run hardening (Windows)

1. Open `http://127.0.0.1:8787/`, register the first account (admin).
2. Set `BWE_ALLOW_REGISTRATION=false` in the environment the task uses
   (edit `install-task.ps1` / `run-headless.ps1` env block) and restart the task.
3. For LAN access, change `BWE_HOST` to `0.0.0.0` and put a TLS proxy (Caddy,
   IIS ARR, or nginx for Windows) in front before exposing it beyond the host.

---

## macOS

```bash
brew install node
npm ci --omit=dev
BWE_DATA_DIR="$HOME/Library/Application Support/bwe" node server/index.js
```

To keep it running, use a launchd agent at
`~/Library/LaunchAgents/in.bwe.engine.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>in.bwe.engine</string>
  <key>WorkingDirectory</key><string>/usr/local/opt/bwe</string>
  <key>ProgramArguments</key><array>
    <string>/usr/local/bin/node</string><string>server/index.js</string>
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>BWE_DATA_DIR</key><string>/usr/local/var/bwe</string>
    <key>BWE_HOST</key><string>127.0.0.1</string>
    <key>BWE_PORT</key><string>8787</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict></plist>
```

```bash
launchctl load ~/Library/LaunchAgents/in.bwe.engine.plist
```

---

## Reverse proxy (TLS)

The engine speaks plain HTTP. Terminate TLS in a proxy:

**Caddy** (automatic certificates) — `Caddyfile`:

```
bwe.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

**nginx**:

```nginx
server {
    listen 443 ssl http2;
    server_name bwe.example.com;
    ssl_certificate     /etc/letsencrypt/live/bwe.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/bwe.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Set `BWE_PUBLIC_URL=https://bwe.example.com` so generated links (agent card,
OAuth callbacks) use the public address.

---

## Configuration

All configuration is via environment variables (see the table in the main
README and the commented template at `/etc/bwe/bwe.env`). Core ones:

| Variable | Default | Purpose |
|---|---|---|
| `BWE_HOST` / `BWE_PORT` | `127.0.0.1` / `8787` | bind address |
| `BWE_DATA_DIR` | `./data` | state directory (must be writable) |
| `BWE_ALLOW_REGISTRATION` | `true` | set `false` after creating the admin |
| `BWE_PUBLIC_URL` | — | public base URL for links/callbacks |
| `OLLAMA_URL` / `OLLAMA_MODEL` | — | local Ollama drafting |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | — | any OpenAI-compatible endpoint (LiteLLM, llamafile, New-API, vLLM, …) |
| `DOCLING_URL` | — | Docling-serve fallback for stubborn PDFs |
| `OAUTH_ISSUER` / `OAUTH_CLIENT_ID` / `OAUTH_CLIENT_SECRET` | — | OIDC single sign-on |
| `BWE_WEBHOOK_URL` | — | n8n-style webhook for autonomy events |
| `BWE_AUTONOMY` / `BWE_AUTONOMY_INTERVAL_MS` | `on` / `900000` | approval-gated autonomy loop |

---

## Backup, restore, upgrade

**Backup** — the engine auto-backs-up the store to `<data dir>/backups/` every
6 hours (keeps 10; tune `BWE_BACKUP_INTERVAL_MS` / `BWE_BACKUP_KEEP`). To
snapshot on demand, stop nothing and copy the state file:

```bash
cp /var/lib/bwe/bwe-store.json /backup/bwe-store-$(date +%F).json
```

or on Windows: copy `%ProgramData%\bwe\data\bwe-store.json`. Restoring is
copying the file back and restarting.

**Upgrade**:

```bash
git pull
npm ci --omit=dev
sudo systemctl restart bwe        # or: docker compose up -d --build
```

The store format is append-tolerant; upgrades are restart-safe.

---

## Health and verification

| Check | Command |
|---|---|
| Agent card | `curl -fsS http://127.0.0.1:8787/.well-known/agent.json` |
| Health (Docker) | `docker inspect --format '{{.State.Health.Status}}' bwe` |
| Logs (systemd) | `journalctl -u bwe -f` |
| Logs (Windows task) | `Get-Content $env:ProgramData\bwe\bwe.log -Tail 50` |

## Known deployment caveats

Documented in `docs/ARCHITECTURE.md` (Security posture): CSRF is guarded by
same-origin checks, per-IP rate limiting is built in (300/min API, 10/min auth
by default), an append-only audit log lives in the store, and the store is
auto-backed up to `<data dir>/backups/` every 6 hours (10 kept; tunable via
`BWE_RATE_*` / `BWE_BACKUP_*`). Remaining gaps: single-file JSON store (fine
for team scale), no RBAC granularity, no encryption at rest. For a raw public
internet deployment, front it with a TLS proxy, keep registration disabled,
and verify the backups directory is included in your offsite backup.
