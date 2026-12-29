@echo off
title US PRINTINGS ERP — LAN Host Server
echo ======================================================
echo   US PRINTINGS — Printing Press Management System
echo   LAN Host Server Launcher (Windows 10 / 11)
echo ======================================================
echo.
set NODE_ENV=production
set PORT=3000
set DB_PATH=database.db

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing application dependencies...
  call npm install
)

if not exist "dist\index.html" (
  echo Building production bundle...
  call npm run build
)
if not exist "server.js" (
  echo Building production server bundle...
  call npm run build
)

echo Initializing SQLite database and verifying integrity...
call npx tsx scripts/init-db.ts
if errorlevel 1 (
  echo [ERROR] Database integrity verification failed!
  pause
  exit /b 1
)

echo.
echo Starting central LAN API server on port %PORT%...
echo Keep this window open while client PCs are connected.
echo Local access: http://localhost:%PORT%
echo Find your LAN IPv4 address via Settings ^> Database ^& Printer.
echo.
node server.js
pause
