@echo off
setlocal
chcp 65001 >nul
if /i "%~1"=="--help" (
    echo run_desktop_dev.bat - Start the 교무.zip client in development mode.
    exit /b 0
)
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js was not found. Install Node.js and try again.
    goto :failed
)
where npm >nul 2>&1
if errorlevel 1 (
    echo npm was not found. Reinstall Node.js and try again.
    goto :failed
)
pushd "%~dp0electron_app"
if errorlevel 1 goto :failed
if not exist "node_modules\.bin\electron-vite.cmd" (
    call npm ci
    if errorlevel 1 goto :app_failed
)
rem A node_modules directory can exist without the Electron runtime.
if not exist "node_modules\electron\install.js" (
    echo Electron package is missing. Run npm ci in electron_app.
    goto :app_failed
)
node "node_modules\electron\install.js"
if errorlevel 1 goto :app_failed
if not exist "node_modules\electron\dist\electron.exe" (
    echo Electron runtime could not be installed. Check the download error above.
    goto :app_failed
)
call npm run dev
if errorlevel 1 goto :app_failed
popd
exit /b 0

:app_failed
popd
:failed
echo.
echo Failed to start the 교무.zip development client. See the error above.
pause
exit /b 1
