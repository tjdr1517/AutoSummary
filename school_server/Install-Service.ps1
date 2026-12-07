#Requires -RunAsAdministrator
param(
    [Parameter(Mandatory = $true)][string]$WinSWPath,
    [string]$Config = (Join-Path $PSScriptRoot 'server.json'),
    [string]$NodePath = (Get-Command node -ErrorAction Stop).Source
)
$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath($PSScriptRoot)
$configPath = (Resolve-Path -LiteralPath $Config).Path
$node = (Resolve-Path -LiteralPath $NodePath).Path
$wrapper = (Resolve-Path -LiteralPath $WinSWPath).Path
$settings = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
if (Get-Service -Name 'CoolCalendarSchool' -ErrorAction SilentlyContinue) { throw '이미 서비스가 있습니다. 업데이트는 서비스를 중지한 뒤 파일을 교체하세요.' }
$configDirectory = Split-Path -Parent $configPath
function Resolve-ConfigPath([string]$Path) {
    if ([IO.Path]::IsPathRooted($Path)) { return [IO.Path]::GetFullPath($Path) }
    return [IO.Path]::GetFullPath((Join-Path $configDirectory $Path))
}
$database = Resolve-ConfigPath $settings.database
if (-not (Test-Path -LiteralPath $database)) { throw '먼저 Initialize-School.ps1로 관리자 계정을 생성하세요.' }
$serviceDirectory = Join-Path $root 'service'
$logs = Join-Path $serviceDirectory 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$serviceExe = Join-Path $serviceDirectory 'CoolCalendarSchool.exe'
Copy-Item -LiteralPath $wrapper -Destination $serviceExe
function Escape-Xml([string]$Value) { return [Security.SecurityElement]::Escape($Value) }
$xml = @"
<service>
  <id>CoolCalendarSchool</id>
  <name>교무.zip 학교 서버</name>
  <description>학교 내부망 업무 협업 서버</description>
  <executable>$(Escape-Xml $node)</executable>
  <arguments>&quot;$(Escape-Xml (Join-Path $root 'server.mjs'))&quot; --config &quot;$(Escape-Xml $configPath)&quot;</arguments>
  <workingdirectory>$(Escape-Xml $root)</workingdirectory>
  <startmode>Automatic</startmode>
  <delayedAutoStart>true</delayedAutoStart>
  <serviceaccount><username>NT AUTHORITY\LocalService</username></serviceaccount>
  <onfailure action="restart" delay="10 sec" />
  <logpath>$(Escape-Xml $logs)</logpath>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>
</service>
"@
[IO.File]::WriteAllText((Join-Path $serviceDirectory 'CoolCalendarSchool.xml'), $xml, (New-Object Text.UTF8Encoding($false)))
# Data directory must be dedicated to this server; no database on a network share.
$dataDirectory = Split-Path -Parent $database
if ($dataDirectory -eq $root -or $dataDirectory -eq $configDirectory) { throw 'database는 별도 data 폴더 안에 저장하세요.' }
& icacls.exe $root /grant '*S-1-5-19:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw '서버 코드 읽기 권한 설정에 실패했습니다.' }
foreach ($path in @($dataDirectory, $logs)) {
    & icacls.exe $path /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "서비스 폴더 권한 설정에 실패했습니다: $path" }
}
$tlsDirectory = Join-Path $dataDirectory 'school-tls'
if (Test-Path -LiteralPath $tlsDirectory) {
    & icacls.exe $tlsDirectory /grant:r '*S-1-5-19:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '서비스 인증서 폴더 권한 설정에 실패했습니다.' }
}
& $serviceExe install
if ($LASTEXITCODE -ne 0) { throw '서비스 설치에 실패했습니다.' }
& $serviceExe start
if ($LASTEXITCODE -ne 0) { throw '서비스 시작에 실패했습니다. service/logs 폴더를 확인하세요.' }
Write-Host '서비스를 설치했습니다. 교내망 방화벽과 실제 PC 접속을 확인하세요.'
Write-Host '자동 백업은 Backup-School.ps1를 작업 스케줄러에 별도로 등록하세요.'
