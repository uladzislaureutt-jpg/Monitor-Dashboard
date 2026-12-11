$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid release version' }
$installer = @(Get-ChildItem 'src-tauri/target/release/bundle/nsis/*.exe')
if ($installer.Count -ne 1) { throw 'Expected one NSIS installer' }
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) { throw 'Missing signing key secret' }
$dir = 'dist-signed-update'
New-Item -ItemType Directory -Force $dir | Out-Null
$name = "Monitor_${version}_x64-setup.exe"
$path = Join-Path $dir $name
Copy-Item $installer[0].FullName $path
$signer = Join-Path $env:RUNNER_TEMP 'monitor-signer/node_modules/.bin/tauri.cmd'
if (-not (Test-Path $signer)) { throw 'Pinned Tauri signer missing' }
& $signer signer sign --app-version $version $path
if ($LASTEXITCODE -ne 0 -or -not (Test-Path "$path.sig")) { throw 'Version-bound signing failed' }
# Verification runs in a separate step without the private key.
$signature = (Get-Content "$path.sig" -Raw).Trim()
if (-not $signature) { throw 'Missing signature' }
$url = "https://github.com/uladzislaureutt-jpg/Monitor-Updates/releases/download/v$version/$name"
$manifest = @{
  version = $version
  notes = "Monitor $version"
  pub_date = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  platforms = @{ 'windows-x86_64' = @{ signature = $signature; url = $url } }
}
$manifest | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8NoBOM (Join-Path $dir 'latest.json')
Get-ChildItem $dir -File | ForEach-Object { "{0}  {1}" -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name } | Set-Content -Encoding utf8NoBOM (Join-Path $dir 'SHA256SUMS.txt')
