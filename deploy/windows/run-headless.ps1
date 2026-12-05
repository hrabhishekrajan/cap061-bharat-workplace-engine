# Bharat Workplace Engine — headless runner used by the scheduled task
# (deploy\windows\install-task.ps1). Keeps running and logs to a file.
param(
    [string]$NodeExe = 'node.exe',
    [string]$RepoRoot,
    [string]$LogFile
)

$ErrorActionPreference = 'Continue'
if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot) }
if (-not $LogFile)  { $LogFile  = "$env:ProgramData\bwe\bwe.log" }
Set-Location $RepoRoot

$env:BWE_HOST     = if ($env:BWE_HOST) { $env:BWE_HOST } else { '127.0.0.1' }
$env:BWE_PORT     = if ($env:BWE_PORT) { $env:BWE_PORT } else { '8787' }
$env:BWE_DATA_DIR = if ($env:BWE_DATA_DIR) { $env:BWE_DATA_DIR } else { "$env:ProgramData\bwe\data" }
$env:NODE_ENV     = 'production'

New-Item -ItemType Directory -Force -Path $env:BWE_DATA_DIR | Out-Null

function Log([string]$msg) {
    "$(Get-Date -Format o)  $msg" | Add-Content -Path $LogFile
}

Log "Starting BWE (host=$($env:BWE_HOST) port=$($env:BWE_PORT) data=$($env:BWE_DATA_DIR))"

if (-not (Test-Path "$RepoRoot\node_modules")) {
    Log "node_modules missing - running npm ci --omit=dev"
    Push-Location $RepoRoot
    & npm ci --omit=dev 2>&1 | ForEach-Object { "$_" } | Add-Content -Path $LogFile
    Pop-Location
}

# Restart loop: the scheduled task settings also restart on failure, but this
# keeps the process alive across transient crashes without re-running npm.
while ($true) {
    & $NodeExe "$RepoRoot\server\index.js" 2>&1 | ForEach-Object { "$_" } | Add-Content -Path $LogFile
    Log "Process exited with code $LASTEXITCODE - restarting in 5s"
    Start-Sleep -Seconds 5
}
