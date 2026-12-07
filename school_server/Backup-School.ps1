param(
    [Parameter(Mandatory = $true)][string]$DestinationDirectory,
    [string]$Config = (Join-Path $PSScriptRoot 'server.json'),
    [string]$NodePath = 'node'
)
$ErrorActionPreference = 'Stop'
$destination = [IO.Path]::GetFullPath($DestinationDirectory)
New-Item -ItemType Directory -Force -Path $destination | Out-Null
$filename = 'school-{0}-{1}.sqlite' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), ([Guid]::NewGuid().ToString('N').Substring(0, 6))
& $NodePath (Join-Path $PSScriptRoot 'server.mjs') --config $Config --backup (Join-Path $destination $filename)
if ($LASTEXITCODE -ne 0) { throw '학교 업무 백업에 실패했습니다.' }
Write-Host "백업 완료: $(Join-Path $destination $filename)"
