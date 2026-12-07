param(
    [string]$Config = (Join-Path $PSScriptRoot 'server.json'),
    [string]$Username = 'admin',
    [string]$Name = '학교 관리자',
    [string]$NodePath = 'node'
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Config)) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'server.example.json') -Destination $Config
}
$secure = Read-Host '관리자 비밀번호 (8자 이상)' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $env:SCHOOL_ADMIN_USER = $Username
    $env:SCHOOL_ADMIN_NAME = $Name
    $env:SCHOOL_ADMIN_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    & $NodePath (Join-Path $PSScriptRoot 'server.mjs') --config $Config --init
    if ($LASTEXITCODE -ne 0) { throw '관리자 초기화에 실패했습니다.' }
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $env:SCHOOL_ADMIN_PASSWORD = $null
    $env:SCHOOL_ADMIN_USER = $null
    $env:SCHOOL_ADMIN_NAME = $null
}
