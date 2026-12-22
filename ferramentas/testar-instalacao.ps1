# Instala em uma maquina limpa, confere o painel local e remove. Usado no CI.
param([Parameter(Mandatory)][string]$Exe)
$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path $Exe).Path
$instalado = "$env:ProgramFiles\MonitorEnergia\MonitorEnergia.exe"
if (Test-Path $instalado) { throw 'O MonitorEnergia ja esta instalado aqui. Este teste e so para maquinas limpas.' }

function Rodar($arquivo, $argumentos) {
  $p = Start-Process $arquivo $argumentos -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "'$argumentos' terminou com codigo $($p.ExitCode)" }
}

Rodar $Exe 'install'
if ((Get-Service MonitorEnergia).Status -ne 'Running') { throw 'O servico nao iniciou' }
$raw = $null
for ($i = 0; $i -lt 30 -and -not $raw.live; $i++) {
  Start-Sleep 1
  try { $raw = Invoke-RestMethod http://localhost:8787/api/raw } catch { }
}
if (-not $raw.live) { Get-Content "$env:ProgramData\MonitorEnergia\logs\service.log"; throw 'Nenhuma leitura chegou ao painel' }
"Leitura ao vivo: $($raw.live.now_total_w) W, perfil $($raw.pc.perfil)"
foreach ($p in '/energia', '/turno.js', '/local.mjs', '/model.mjs', '/insights.mjs', '/hours.mjs', '/celesc.mjs', '/time.mjs') {
  if ((Invoke-WebRequest "http://localhost:8787$p" -UseBasicParsing).StatusCode -ne 200) { throw "$p nao respondeu" }
}

Rodar $instalado 'uninstall'
Start-Sleep 6
if (Get-Service MonitorEnergia -ErrorAction SilentlyContinue) { throw 'O servico nao foi removido' }
if (Test-Path $instalado) { throw 'O programa nao foi removido' }
if (-not (Test-Path "$env:ProgramData\MonitorEnergia\config.json")) { throw 'A configuracao deveria ter sido mantida' }
'Instalacao, leitura e remocao conferidas.'
