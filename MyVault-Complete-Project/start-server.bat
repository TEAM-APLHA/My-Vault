@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 18 or later is required to run MyVault's local backend.
  echo You can still open MyVault.html for browser-only mode.
  pause
  exit /b 1
)
node server.js
pause
