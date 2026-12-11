$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$installers = @(Get-ChildItem 'src-tauri/target/release/bundle/nsis/*.exe')
if ($installers.Count -ne 1) { throw 'Expected exactly one Windows installer' }
$seed = 'src-tauri/seed/world-trends-23.zip'
$expected = 'b1c623a295b23823100a7dea394051884051aecba2518d8d7c4b894066675099'
if ((Get-FileHash $seed -Algorithm SHA256).Hash.ToLower() -ne $expected) {
  throw 'World Trends seed checksum mismatch'
}
$kit = "dist-operator/Monitor-$version-world-trends-23"
if (Test-Path $kit) { Remove-Item $kit -Recurse -Force }
New-Item -ItemType Directory -Force $kit | Out-Null
Copy-Item $installers[0].FullName "$kit/Monitor_${version}_x64-setup.exe"
Copy-Item $seed "$kit/World-Trends-23.zip"
$instructions = Get-Content 'distribution/operator/README-ru.txt' -Raw
$instructions = $instructions.Replace('0.9.59', $version)
if ($env:SIGNED_UPDATE -eq 'true') {
  $instructions = $instructions -replace '(?s)3\. При первом запуске.*?(?=4\. Для дальнейшей)', "3. В публичном установщике начальный архив не встроен. При необходимости импортируйте World-Trends-23.zip вручную через раздел Данные. Для обычного обновления существующего приложения это не требуется.`r`n"
}
$instructions | Set-Content -Encoding utf8 "$kit/README-ru.txt"
$checksums = Get-ChildItem $kit -File | Sort-Object Name | ForEach-Object {
  "{0}  {1}" -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name
}
$checksums | Set-Content "$kit/SHA256SUMS.txt" -Encoding utf8
Compress-Archive -Path "$kit/*" -DestinationPath "$kit.zip" -Force
Write-Output "Operator kit: $kit.zip"
