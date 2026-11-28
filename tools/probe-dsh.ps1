param([int]$Port = 52549)
$pids = (Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue).Id
foreach ($p in $pids) {
  $ports = Get-NetTCPConnection -State Listen -OwningProcess $p -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty LocalPort
  if ($ports) { Write-Output ("pid {0} -> {1}" -f $p, ($ports -join ', ')) }
}
try {
  $r = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:{0}/" -f $Port) -TimeoutSec 6
  Write-Output ("root={0}" -f $r.StatusCode)
} catch {
  Write-Output ("rootERR: {0}" -f $_.Exception.Message)
}
try {
  $r = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:{0}/plugins/dsh-bash-env/agents" -f $Port) -TimeoutSec 6
  Write-Output ("agents={0} len={1}" -f $r.StatusCode, $r.Content.Length)
  Write-Output $r.Content.Substring(0, [Math]::Min(240, $r.Content.Length))
} catch {
  Write-Output ("agentsERR: {0}" -f $_.Exception.Message)
}
