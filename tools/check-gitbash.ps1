$exe = 'D:\Apps\Git\bin\bash.exe'
if (-not (Test-Path $exe)) { Write-Output "missing $exe"; exit 1 }
Write-Output ('--- direct run ---')
& $exe --noprofile --norc -c 'uname -s; echo OSTYPE=$OSTYPE; echo MINGW=$MSYSTEM; pwd'
Write-Output ('exit=' + $LASTEXITCODE)
