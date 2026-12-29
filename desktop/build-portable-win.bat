@echo off
title US PRINTINGS ERP - Build Portable Windows EXE
echo ==========================================================
echo   US PRINTINGS ERP - Portable Windows x64 Builder
echo ==========================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-portable-win.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Portable build failed. Review the error above.
  pause
  exit /b 1
)
echo.
pause
