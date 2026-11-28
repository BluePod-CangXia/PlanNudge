$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
if (Test-Path 'smoke-done.txt') { Remove-Item -LiteralPath 'smoke-done.txt' -Force }
& node scripts\smoke.js *> smoke.log
"SMOKE_EXIT=$LASTEXITCODE" | Out-File -FilePath 'smoke-done.txt' -Encoding utf8
