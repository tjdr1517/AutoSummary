@echo off
setlocal
if /i "%~1"=="--help" (
    echo run_school_server.bat lan   - Open the school LAN server console.
    echo run_school_server.bat local - Open the local preview server console.
    exit /b 0
)
if /i "%~1"=="local" goto :local
if /i "%~1"=="lan" goto :lan
if not "%~1"=="" (
    echo Usage: run_school_server.bat [lan ^| local]
    exit /b 1
)
goto :lan

:local
set "SERVER_MODE=--local"
goto :console

:lan
set "SERVER_MODE=--lan"

:console
set "ELECTRON=%~dp0electron_app\node_modules\electron\dist\electron.exe"
if not exist "%ELECTRON%" (
    echo Electron runtime is missing. Run npm ci in electron_app first.
    exit /b 1
)
start "" "%ELECTRON%" "%~dp0electron_app\server-console\main.cjs" %SERVER_MODE%
exit /b %errorlevel%
