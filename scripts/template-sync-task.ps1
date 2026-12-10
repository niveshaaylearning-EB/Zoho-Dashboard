# Sets up (or removes) the PC's Zoho template sync as a hidden Windows task that starts when you sign in.
#
#   powershell -ExecutionPolicy Bypass -File scripts\template-sync-task.ps1            # set up and start it
#   powershell -ExecutionPolicy Bypass -File scripts\template-sync-task.ps1 -Remove    # stop and remove it
#
# The task only runs apps/api/scripts/template-sync-pc.ts (no window): templates from the signed-in Zoho
# window go into the shared database every hour. Keep the Zoho window open (start-zoho-browser.bat).
# Log: logs\template-sync.log
param([switch]$Remove)

$name = "Niveshaay Zoho template sync"
$root = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $PSScriptRoot "template-sync-hidden.vbs"

function Stop-Sync {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -like "*template-sync-pc.ts*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
  Stop-Sync
  Write-Output "Removed the task and stopped the sync."
  exit 0
}

$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$vbs`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
  -Description "Copies new and changed Zoho email templates into the dashboard's database every hour (no window)." -Force | Out-Null

Stop-Sync  # a fresh start, so only one copy runs
Start-ScheduledTask -TaskName $name
Write-Output "Set up: '$name' starts at sign-in and is running now. Log: $root\logs\template-sync.log"
