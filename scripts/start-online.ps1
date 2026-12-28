param(
  [switch]$Demo
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path '.env')) {
  throw 'Missing .env. Copy .env.example to .env and set API_TOKEN and DISCORD_TOKEN first.'
}

$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { $python = 'python' }

$envMap = @{}
foreach ($line in Get-Content '.env') {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
    $envMap[$matches[1]] = $matches[2].Trim().Trim('"').Trim("'")
  }
}
$port = 8090
if ($envMap.ContainsKey('BOT_PORT') -and $envMap['BOT_PORT']) { $port = [int]$envMap['BOT_PORT'] }

if (-not $envMap.ContainsKey('API_TOKEN') -or -not $envMap['API_TOKEN']) {
  throw 'API_TOKEN is empty in .env; it is required for --serve.'
}
if (-not $Demo -and (-not $envMap.ContainsKey('DISCORD_TOKEN') -or -not $envMap['DISCORD_TOKEN'])) {
  throw 'DISCORD_TOKEN is empty in .env. Fill your Discord user token, or run with -Demo to test the online tunnel using demo data.'
}

$cf = $env:ZORR_CLOUDFLARED
if (-not $cf -or -not (Test-Path $cf)) {
  $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($cmd) { $cf = $cmd.Source }
}
if (-not $cf -or -not (Test-Path $cf)) {
  $cfDir = Join-Path $env:LOCALAPPDATA 'zorr-hub'
  New-Item -ItemType Directory -Path $cfDir -Force | Out-Null
  $cf = Join-Path $cfDir 'cloudflared.exe'
  if (-not (Test-Path $cf)) {
    Write-Host 'Downloading cloudflared...'
    curl.exe -4 -L --fail -s -o $cf 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe'
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $cf)) {
      throw 'Failed to download cloudflared. Install it manually and add it to PATH.'
    }
  }
}

$logDir = Join-Path $root 'var'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$tunnelLog = Join-Path $logDir 'cloudflared.log'
Remove-Item $tunnelLog -ErrorAction SilentlyContinue

$tunnel = $null
$bot = $null
try {
  $tunnel = Start-Process -FilePath $cf -ArgumentList @(
    'tunnel', '--url', "http://127.0.0.1:$port", '--no-autoupdate', '--logfile', $tunnelLog
  ) -PassThru -WindowStyle Hidden

  $tunnelUrl = $null
  for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Path $tunnelLog) {
      $match = Select-String -Path $tunnelLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -AllMatches | Select-Object -First 1
      if ($match) {
        $tunnelUrl = $match.Matches[0].Value
        break
      }
    }
  }
  if (-not $tunnelUrl) {
    throw "Could not read cloudflared tunnel URL. Check var\cloudflared.log."
  }

  $botArgs = if ($Demo) { @('bot/main.py', '--demo') } else { @('bot/main.py', '--serve') }
  $bot = Start-Process -FilePath $python -ArgumentList $botArgs -PassThru -NoNewWindow

  Write-Host ''
  Write-Host 'Zorr Hub online tunnel is starting.'
  Write-Host "Online site : https://zorr-hub.traesite.cn/spawn/#api-config"
  Write-Host "API address : $tunnelUrl"
  Write-Host 'API token   : see API_TOKEN in .env'
  if ($Demo) {
    Write-Host 'Mode        : DEMO data (fill DISCORD_TOKEN and rerun without -Demo for live Discord capture).'
  } else {
    Write-Host 'Mode        : LIVE Discord capture.'
  }
  Write-Host 'Keep this window open. Press Ctrl+C to stop bot and tunnel.'
  Write-Host ''

  while ($true) {
    Start-Sleep -Seconds 1
    if ($bot.HasExited) { throw 'Bot process exited. Check the output above for errors.' }
    if ($tunnel.HasExited) { throw 'cloudflared process exited. Check var\cloudflared.log.' }
  }
}
finally {
  if ($bot -and -not $bot.HasExited) {
    Stop-Process -Id $bot.Id -Force -ErrorAction SilentlyContinue
  }
  if ($tunnel -and -not $tunnel.HasExited) {
    Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue
  }
}
