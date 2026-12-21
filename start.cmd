@echo off
setlocal
cd /d "%~dp0"
where.exe node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ is required. https://nodejs.org/
  pause
  exit /b 1
)
node server\main.js --open %*
if errorlevel 1 pause
