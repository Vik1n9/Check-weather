@echo off
rem Starts the local data server and opens the dashboard full screen in Edge.
rem Close the dashboard with Alt+F4, and the server by closing its window.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required: https://nodejs.org/
  pause
  exit /b 1
)
start "Check-weather server" /min node server.js
timeout /t 8 /nobreak >nul
start "" msedge --kiosk http://localhost:4173/ --edge-kiosk-type=fullscreen --no-first-run --user-data-dir="%LOCALAPPDATA%\CheckWeatherKiosk"
