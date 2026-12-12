@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Electron is not installed. Run npm ci once in this folder.
  pause
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE=1"
"node_modules\electron\dist\electron.exe" "scripts\debug.cjs"
if errorlevel 1 pause
