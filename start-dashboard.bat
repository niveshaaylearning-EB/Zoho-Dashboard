@echo off
cd /d "%~dp0"

start /b "" powershell -NoProfile -Command "Start-Sleep -Seconds 10; Start-Process 'http://localhost:3000'"

npm run dev
