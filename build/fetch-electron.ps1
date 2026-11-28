$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$log = Join-Path $root 'electron-download.log'
$done = Join-Path $root 'electron-done.txt'
if (Test-Path $done) { Remove-Item -LiteralPath $done -Force }

$env:ELECTRON_MIRROR = 'https://registry.npmmirror.com/-/binary/electron/'
$env:ELECTRON_CUSTOM_DIR = '{{ version }}'

"START $(Get-Date -Format o)" | Out-File -FilePath $log -Encoding utf8
& node (Join-Path $root 'node_modules\electron\install.js') *>> $log
"ELECTRON_EXIT=$LASTEXITCODE" | Out-File -FilePath $log -Append -Encoding utf8

@(
  "path_txt=$(Test-Path (Join-Path $root 'node_modules\electron\path.txt'))",
  "electron_exe=$(Test-Path (Join-Path $root 'node_modules\electron\dist\electron.exe'))"
) | Out-File -FilePath $done -Encoding utf8
