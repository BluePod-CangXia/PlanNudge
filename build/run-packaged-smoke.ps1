$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe = (Get-ChildItem (Join-Path $root 'dist\win-unpacked') -Filter '*.exe' | Select-Object -First 1).FullName
$log = Join-Path $root 'packaged-smoke-done.txt'
$env:PLANNUDGE_SMOKE = '1'
$p = Start-Process -FilePath $exe -PassThru
$p.WaitForExit(120000) | Out-Null
if (-not $p.HasExited) {
  $p.Kill()
  "PACKAGED_EXIT=TIMEOUT exe=$exe" | Out-File -LiteralPath $log -Encoding utf8
} else {
  "PACKAGED_EXIT=$($p.ExitCode) exe=$exe" | Out-File -LiteralPath $log -Encoding utf8
}
