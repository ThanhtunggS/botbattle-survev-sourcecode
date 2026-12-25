@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"

title Survev Bot Battle Server (Windows)

rem Ensure Node.js is on PATH
where node >nul 2>nul
if errorlevel 1 (
    if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
    if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
)

where node >nul 2>nul
if errorlevel 1 (
    echo [Server] Khong tim thay Node.js. Dang thu tu dong cai dat Node.js LTS qua winget...
    where winget >nul 2>nul
    if not errorlevel 1 (
        winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
        if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
        if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
    )
)

where node >nul 2>nul
if errorlevel 1 (
    echo.
    echo [LOI] May chua co Node.js. Vui long cai Node.js v22 LTS tu https://nodejs.org/
    pause
    exit /b 1
)

rem Ensure pnpm is available
where pnpm >nul 2>nul
if errorlevel 1 (
    echo [Server] Dang kich hoat pnpm@12.23.0...
    where corepack >nul 2>nul
    if not errorlevel 1 (
        call corepack enable >nul 2>nul
        call corepack prepare pnpm@12.23.0 --activate
    )
)

where pnpm >nul 2>nul
if errorlevel 1 (
    call npm install -g pnpm@12.23.0
)

where pnpm >nul 2>nul
if errorlevel 1 (
    echo.
    echo [LOI] Khong cai duoc pnpm. Vui long chay: npm install -g pnpm@12.23.0
    pause
    exit /b 1
)

if not exist "%~dp0node_modules" (
    echo [Server] Dang cai dat thu vien lan dau ^(pnpm install^)...
    call pnpm install --no-frozen-lockfile
    if errorlevel 1 (
        echo [LOI] pnpm install that bai.
        pause
        exit /b 1
    )
)

if not exist "%~dp0server\dist\index.js" (
    echo [Server] Dang build server...
    call pnpm --dir server build
    if errorlevel 1 (
        echo [LOI] Build server that bai.
        pause
        exit /b 1
    )
)

if not exist "%~dp0client\dist\index.html" (
    echo [Server] Dang build Web Spectate Client ^(tuy chon^)...
    call pnpm --dir client build
    if errorlevel 1 (
        echo [CANH BAO] Bo qua build Web Spectate Client. Server API ^& Game van chay binh thuong.
    )
)

if "%PUBLIC_HOST%"=="" set "PUBLIC_HOST=127.0.0.1"
echo [Server] Khoi chay Survev Bot Battle Server ^(PUBLIC_HOST=%PUBLIC_HOST%, API=:8000, GAME=:8001^)...
node "%~dp0docker-entrypoint.mjs"
if errorlevel 1 (
    echo.
    echo [LOI] Server da dung voi ma loi %errorlevel%.
    pause
    exit /b %errorlevel%
)
exit /b 0
