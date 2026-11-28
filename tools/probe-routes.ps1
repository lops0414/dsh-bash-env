param([int]$Port = 52549)
foreach ($path in @('detect?path=', 'agents', 'terminal-state?session=session-ec237c08-63c8-41b9-b493-79190b41d2d2')) {
  Write-Output ("== {0} ==" -f $path)
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:{0}/plugins/dsh-bash-env/{1}" -f $Port, $path) -TimeoutSec 8
    Write-Output $r.Content
  } catch {
    Write-Output ("ERR: {0}" -f $_.Exception.Message)
  }
}
