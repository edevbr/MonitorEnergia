# Compila e roda os testes do coletor.
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = Join-Path $PSScriptRoot 'saida\testes'
New-Item -ItemType Directory -Force $out | Out-Null
$exe = Join-Path $out 'CollectorTests.exe'
$a = @('/nologo', '/target:exe', '/platform:x64', '/codepage:65001', "/out:$exe", '/main:MonitorEnergia.Tests.CollectorTests',
  '/r:System.ServiceProcess.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
  "/r:$PSScriptRoot\lib\LibreHardwareMonitorLib.dll")
Get-ChildItem "$PSScriptRoot\pcs\*.json" | ForEach-Object { $a += "/resource:$($_.FullName),pcs/$($_.Name)" }
Get-ChildItem "$PSScriptRoot\src\*.cs", "$PSScriptRoot\tests\*.cs" | ForEach-Object { $a += $_.FullName }
& $csc $a
if ($LASTEXITCODE -ne 0) { throw "Falha na compilacao dos testes (codigo $LASTEXITCODE)" }
Copy-Item "$PSScriptRoot\lib\*.dll" $out -Force
& $exe
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
