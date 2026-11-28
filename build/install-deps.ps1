$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$log = Join-Path $root 'npm-install.log'
$done = Join-Path $root 'npm-done.txt'
if (Test-Path $done) { Remove-Item -LiteralPath $done -Force }
"START $(Get-Date -Format o)" | Out-File -FilePath $log -Encoding utf8

& npm install --no-fund --no-audit --ignore-scripts 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
"INSTALL_EXIT=$LASTEXITCODE" | Out-File -FilePath $log -Append -Encoding utf8

$electronInstall = Join-Path $root 'node_modules\electron\install.js'
if (Test-Path $electronInstall) {
  "ELECTRON_DOWNLOAD_START" | Out-File -FilePath $log -Append -Encoding utf8
  & node $electronInstall 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
  "ELECTRON_EXIT=$LASTEXITCODE" | Out-File -FilePath $log -Append -Encoding utf8
}
else {
  "ELECTRON_INSTALL_JS_MISSING" | Out-File -FilePath $log -Append -Encoding utf8
}

$lines = @(
  "node_modules=$(Test-Path (Join-Path $root 'node_modules'))",
  "electron_pkg=$(Test-Path (Join-Path $root 'node_modules\electron\package.json'))",
  "electron_exe=$(Test-Path (Join-Path $root 'node_modules\electron\dist\electron.exe'))",
  "builder_pkg=$(Test-Path (Join-Path $root 'node_modules\electron-builder\package.json'))"
)
$lines | Out-File -FilePath $done -Encoding utf8
