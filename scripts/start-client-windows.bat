@echo off
title US PRINTINGS ERP — LAN Client Workstation
echo ======================================================
echo   US PRINTINGS — Client Workstation Launcher
echo ======================================================
echo.
set /p SERVER_URL=Enter Host Server LAN URL (e.g. http://192.168.1.50:3000): 
if "%SERVER_URL%"=="" (
  set SERVER_URL=http://localhost:3000
)

echo Opening US PRINTINGS ERP at %SERVER_URL% ...
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=%SERVER_URL%
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=%SERVER_URL%
) else (
  start "" "%SERVER_URL%"
)
