@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Installing Node.js dependencies...
  call npm install
)
echo Starting StoreGuard AI server at http://localhost:3000 ...
start "" "http://localhost:3000"
node server.js
pause
