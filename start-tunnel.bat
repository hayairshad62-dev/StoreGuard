@echo off
setlocal
cd /d "%~dp0"

set "CF_EXE=cloudflared"
where cloudflared >nul 2>nul
if errorlevel 1 (
  if exist "%LOCALAPPDATA%\Programs\cloudflared\cloudflared.exe" (
    set "CF_EXE=%LOCALAPPDATA%\Programs\cloudflared\cloudflared.exe"
  ) else (
    echo [StoreGuard AI] cloudflared is not installed yet.
    echo Install it once in PowerShell:
    echo   winget install Cloudflare.cloudflared
    echo Then run start-tunnel.bat again after starting start.bat.
    pause
    exit /b 1
  )
)

echo [StoreGuard AI] Starting temporary HTTPS tunnel to http://127.0.0.1:3000 ...
echo Keep start.bat running in another window.
echo Copy the https://*.trycloudflare.com URL shown below and:
echo   1. Set APP_BASE_URL and TRUST_PROXY=true in .env
echo   2. Add the hostname to Firebase Console -^> Authentication -^> Settings -^> Authorized domains
echo.
"%CF_EXE%" tunnel --url http://127.0.0.1:3000
pause
