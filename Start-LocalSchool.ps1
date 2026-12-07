param()
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot 'school_server\local-server.json'
$serverPath = Join-Path $PSScriptRoot 'school_server\server.mjs'
if (-not (Test-Path -LiteralPath $configPath)) { throw 'Local server configuration not found: school_server\local-server.json' }
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
if ($config.host -ne '127.0.0.1' -or $config.tlsCert -or $config.tlsKey) { throw 'This launcher only starts the local loopback preview server.' }
if ($config.port -lt 1 -or $config.port -gt 65535) { throw 'Invalid local server port.' }
$databasePath = [IO.Path]::GetFullPath((Join-Path (Split-Path $configPath) $config.database))
if (-not (Test-Path -LiteralPath $databasePath -PathType Leaf)) { throw 'Existing school database not found. Restore it before starting the server.' }
$nodePath = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
function Test-LocalSchool {
    try {
        $status = & $nodePath --no-warnings (Join-Path $PSScriptRoot 'school_server\server-console.mjs') status $configPath
        return $LASTEXITCODE -eq 0 -and ($status | ConvertFrom-Json).healthy
    } catch { return $false }
}
if (Test-LocalSchool) { Write-Host 'Local school server is already running.'; exit 0 }
if (Get-NetTCPConnection -LocalPort $config.port -State Listen -ErrorAction SilentlyContinue) { throw 'The local server port is used by another application.' }
$logDirectory = Join-Path $PSScriptRoot 'school_server\data\logs'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
$process = Start-Process -FilePath $nodePath -ArgumentList @(('"{0}"' -f $serverPath), '--config', ('"{0}"' -f $configPath)) -WorkingDirectory (Split-Path $serverPath) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDirectory 'local-server.log') -RedirectStandardError (Join-Path $logDirectory 'local-server-error.log')
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if ($process.HasExited) { throw 'Local school server exited. Check school_server\data\logs\local-server-error.log.' }
    if (Test-LocalSchool) { Write-Host ('Local school server ready: https://127.0.0.1:{0}' -f $config.port); exit 0 }
    Start-Sleep -Milliseconds 300
}
throw 'Local school server did not become ready. Check school_server\data\logs.'
