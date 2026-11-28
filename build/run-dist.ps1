$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
if (Test-Path 'dist-done.txt') { Remove-Item -LiteralPath 'dist-done.txt' -Force }

$env:ELECTRON_MIRROR = 'https://registry.npmmirror.com/-/binary/electron/'
$env:ELECTRON_CUSTOM_DIR = '{{ version }}'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://registry.npmmirror.com/-/binary/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'

"START $(Get-Date -Format o)" | Out-File -FilePath 'dist.log' -Encoding utf8
& node (Join-Path $root 'node_modules\electron-builder\cli.js') --win nsis *>> 'dist.log'
"DIST_EXIT=$LASTEXITCODE" | Out-File -FilePath 'dist-done.txt' -Encoding utf8
