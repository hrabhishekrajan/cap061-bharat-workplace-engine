# Bharat Workplace Engine — Windows background install (Task Scheduler service).
# Registers a start-at-boot task that runs the engine headlessly and restarts it
# on failure. Run once in an elevated PowerShell:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install-task.ps1
# Remove later with:  Unregister-ScheduledTask -TaskName BharatWorkplaceEngine -Confirm:$false

#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'

$taskName = 'BharatWorkplaceEngine'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$launcher = "$repoRoot\deploy\windows\run-headless.ps1"
$logFile  = "$env:ProgramData\bwe\bwe.log"
New-Item -ItemType Directory -Force -Path "$env:ProgramData\bwe" | Out-Null

# node.exe may not be on the SYSTEM path — resolve it now and bake it into the action.
$nodeExe = (Get-Command node.exe).Source

$action    = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`" -NodeExe `"$nodeExe`" -RepoRoot `"$repoRoot`" -LogFile `"$logFile`""
$triggerBoot  = New-ScheduledTaskTrigger -AtStartup
$triggerLogon = New-ScheduledTaskTrigger -AtLogOn
$settings  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName `
    -Action $action `
    -Trigger $triggerBoot, $triggerLogon `
    -Settings $settings `
    -RunLevel Highest `
    -Description 'Bharat Workplace Engine - autonomous operations workspace' `
    -Force | Out-Null

Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 3

Write-Host ""
Write-Host "Installed and started." -ForegroundColor Green
Write-Host "  Task name : $taskName"
Write-Host "  Log file  : $logFile"
Write-Host "  App URL   : http://127.0.0.1:8787  (set BWE_HOST=0.0.0.0 in run-headless.ps1 env block to expose on LAN)"
Write-Host ""
Write-Host "Manage:  Get-ScheduledTask $taskName | Get-ScheduledTaskInfo"
Write-Host "Stop:    Stop-ScheduledTask $taskName"
Write-Host "Remove:  Unregister-ScheduledTask -TaskName $taskName -Confirm:`$false"
