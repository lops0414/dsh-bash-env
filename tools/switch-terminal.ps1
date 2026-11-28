param(
  [Parameter(Mandatory = $true)][string]$Mode,
  [string]$Session = 'session-ec237c08-63c8-41b9-b493-79190b41d2d2',
  [int]$Port = 52549
)
$body = @{ session = $Session; mode = $Mode } | ConvertTo-Json -Compress
try {
  $r = Invoke-WebRequest -UseBasicParsing -Method POST `
    -Uri ("http://127.0.0.1:{0}/plugins/dsh-bash-env/session-mode" -f $Port) `
    -ContentType 'application/json' -Body $body -TimeoutSec 30
  Write-Output $r.Content
} catch {
  Write-Output ("ERR: {0}" -f $_.Exception.Message)
}
