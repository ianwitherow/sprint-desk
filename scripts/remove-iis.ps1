# Removes the Sprint Desk IIS site, its app pool, web.config and the hosts entry. Run elevated.
$ErrorActionPreference = 'Stop'
$siteName = 'Sprint Desk'
$poolName = 'SprintDesk'
$hostName = 'sprint.localhost'
$app = Split-Path -Parent $PSScriptRoot

Import-Module WebAdministration
# Remove the folder permission while the pool identity still exists, or its name can't be resolved.
& icacls.exe $app /remove "IIS AppPool\$poolName" /Q | Out-Null
if (Test-Path "IIS:\Sites\$siteName") { Remove-Website -Name $siteName }
if (Test-Path "IIS:\AppPools\$poolName") { Remove-WebAppPool -Name $poolName }
Remove-Item (Join-Path $app 'web.config') -ErrorAction SilentlyContinue

$hosts = "$env:windir\System32\drivers\etc\hosts"
(Get-Content $hosts) | Where-Object { $_ -notmatch "\s$([regex]::Escape($hostName))\s*$" } | Set-Content $hosts
Write-Host "Removed $siteName." -ForegroundColor Green
