$ErrorActionPreference = 'Stop'
$publicKey = $env:MONITOR_UPDATER_PUBLIC_KEY
if ([string]::IsNullOrWhiteSpace($publicKey) -or $publicKey.Length -lt 40) {
  throw 'Set MONITOR_UPDATER_PUBLIC_KEY to the content of the Tauri .pub file'
}
try { $null = [Convert]::FromBase64String($publicKey.Trim()) } catch { throw 'Invalid Tauri public key format' }
$configPath = 'src-tauri/tauri.conf.json'
$config = Get-Content $configPath -Raw | ConvertFrom-Json -AsHashtable
$config.plugins.updater.pubkey = $publicKey.Trim()
$config.plugins.updater.endpoints = @('https://github.com/uladzislaureutt-jpg/Monitor-Updates/releases/latest/download/latest.json')
$config.plugins.updater.requireSignedVersion = $true
$config.plugins.updater.allowDowngrades = $false
# The installer is signed in a separate step by a CLI supporting --app-version.
# No signing secret is present during npm install, Rust compilation or bundling.
$config.bundle.createUpdaterArtifacts = $false
# Public installers must contain code and tools only, never archived news.
$config.bundle.resources = @($config.bundle.resources | Where-Object { $_ -ne 'seed/world-trends-23.zip' })
if (@($config.bundle.resources | Where-Object { $_ -match '(?i)seed|\.zip$|\.sqlite' }).Count -ne 0) { throw 'Unexpected private data resource in public installer' }
$config | ConvertTo-Json -Depth 30 | Set-Content -Encoding utf8 $configPath
"MONITOR_UPDATER_ENABLED=1" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
