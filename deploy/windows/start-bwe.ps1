# Bharat Workplace Engine — Windows launcher (foreground console).
# Usage:  powershell -ExecutionPolicy Bypass -File deploy\windows\start-bwe.ps1
# Or double-click start-bwe.bat in this folder.

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)   # deploy\windows -> deploy -> repo root
Set-Location $repoRoot

# --- Node check -------------------------------------------------------------
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Host "Node.js was not found. Install Node.js 22 LTS from https://nodejs.org (default options) and re-run." -ForegroundColor Red
    exit 1
}
$nodeMajor = [int]((node -v) -replace '^v(\d+)\..*','$1')
if ($nodeMajor -lt 20) {
    Write-Host "Node.js $(node -v) found; version 20 or newer is required." -ForegroundColor Red
    exit 1
}

# --- Dependencies -----------------------------------------------------------
if (-not (Test-Path "$repoRoot\node_modules")) {
    Write-Host "Installing dependencies (first run)..."
    npm ci --omit=dev
    if ($LASTEXITCODE -ne 0) { npm install --omit=dev }
}

# --- Data + config ----------------------------------------------------------
$dataDir = "$env:ProgramData\bwe\data"
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

$env:BWE_HOST = if ($env:BWE_HOST) { $env:BWE_HOST } else { '127.0.0.1' }
$env:BWE_PORT = if ($env:BWE_PORT) { $env:BWE_PORT } else { '8787' }
$env:BWE_DATA_DIR = if ($env:BWE_DATA_DIR) { $env:BWE_DATA_DIR } else { $dataDir }

Write-Host "Starting Bharat Workplace Engine on http://$($env:BWE_HOST):$($env:BWE_PORT)" -ForegroundColor Green
Write-Host "Data directory: $dataDir  (Ctrl+C to stop)"
node "$repoRoot\server\index.js"
