@echo off
setlocal
chcp 65001 >nul
if /i "%~1"=="--help" (
    echo run_desktop_calendar.bat - Start the existing 교무.zip release client.
    exit /b 0
)
set "APP=%~dp0electron_app"
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js is required to read the current release version.
    exit /b 1
)
set "APP_VERSION="
pushd "%APP%" || exit /b 1
for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "APP_VERSION=%%V"
popd
if not defined APP_VERSION (
    echo Could not read the client version from electron_app\package.json.
    exit /b 1
)
set "BUILT=%APP%\release\current\%APP_VERSION%\win-unpacked\교무.zip.exe"
if not exist "%BUILT%" set "BUILT=%APP%\release\current\%APP_VERSION%\win-unpacked\CoolCalendar.exe"
if not exist "%BUILT%" (
    echo Release client not found: "%BUILT%"
    echo To run the source, use run_desktop_dev.bat.
    exit /b 1
)
start "" "%BUILT%"
exit /b %errorlevel%
