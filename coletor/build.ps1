# Compila o MonitorEnergia.exe, um arquivo so. Usa o csc.exe que ja vem no Windows: nao precisa instalar nada.
param([string]$Saida = (Join-Path $PSScriptRoot 'saida'))
$ErrorActionPreference = 'Stop'
$servidor = Join-Path (Split-Path $PSScriptRoot -Parent) 'servidor'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw 'csc.exe do .NET Framework 4.x nao encontrado' }
New-Item -ItemType Directory -Force $Saida | Out-Null
$exe = Join-Path $Saida 'MonitorEnergia.exe'

$a = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001', "/out:$exe",
  "/win32icon:$PSScriptRoot\monitorenergia.ico", "/win32manifest:$PSScriptRoot\app.manifest",
  '/r:System.ServiceProcess.dll', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll')
Get-ChildItem "$PSScriptRoot\lib\*.dll" | ForEach-Object { $a += "/resource:$($_.FullName),lib/$($_.Name)" }
$a += "/r:$PSScriptRoot\lib\LibreHardwareMonitorLib.dll"
Get-ChildItem "$PSScriptRoot\pcs\*.json" | ForEach-Object { $a += "/resource:$($_.FullName),pcs/$($_.Name)" }
'turno.html', 'turno.js' | ForEach-Object { $a += "/resource:$servidor\public\$_,painel/$_" }
# O painel local usa os mesmos calculos do servidor.
'local', 'model', 'insights', 'hours', 'celesc', 'time' | ForEach-Object { $a += "/resource:$servidor\$_.mjs,painel/$_.mjs" }
Get-ChildItem "$PSScriptRoot\src\*.cs" | ForEach-Object { $a += $_.FullName }

& $csc $a
if ($LASTEXITCODE -ne 0) { throw "A compilacao falhou (codigo $LASTEXITCODE)" }
Write-Output "Compilado: $exe ($([math]::Round((Get-Item $exe).Length / 1MB, 1)) MB)"
