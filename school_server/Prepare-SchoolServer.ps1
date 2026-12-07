#Requires -RunAsAdministrator
param(
    [string]$NodePath = (Get-Command node -ErrorAction Stop).Source,
    [string]$ServerIP = '10.45.67.2'
)
$ErrorActionPreference = 'Stop'
$network = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Where-Object { $_.IPAddress -eq $ServerIP -and $_.AddressState -eq 'Preferred' } | Select-Object -First 1
if (-not $network) {
    throw "이 설치 파일은 IP가 $serverIP 인 학교 서버에서 실행해야 합니다. 현재 PC에는 해당 주소가 없습니다."
}
$node = (Resolve-Path -LiteralPath $NodePath).Path
& $node --input-type=module -e "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(':memory:'); db.close();"
if ($LASTEXITCODE -ne 0) { throw 'Node.js의 SQLite 지원을 확인하세요. 서버 안내서의 Node.js 요구 버전을 설치해야 합니다.' }
$config = Join-Path $PSScriptRoot 'server.json'
if (Test-Path -LiteralPath $config) { throw 'server.json이 이미 있습니다. 기존 설정을 덮어쓰지 않습니다. 설치 안내서의 이어서 진행하기를 확인하세요.' }
$settings = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'server.school.example.json') -Raw | ConvertFrom-Json
$settings.host = $ServerIP
$settings.allowedNetworks = @("$ServerIP/$($network.PrefixLength)", '127.0.0.1/32')
[IO.File]::WriteAllText($config, ($settings | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
Write-Host '학교망 HTTPS 서버 설정을 준비했습니다.'
Write-Host '다음 명령으로 관리자 계정을 만드세요: .\Initialize-School.ps1'
Write-Host ('교직원 접속 주소: https://{0}:{1}' -f $ServerIP, $settings.port)
Write-Host '학교서버-설치안내.md에 따라 서비스와 방화벽을 설정하세요.'
