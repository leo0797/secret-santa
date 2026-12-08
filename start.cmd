@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
title Тайный Санта

set "ROOT=%~dp0"
set "BUNDLED=%ROOT%.runtime\node-v26.13.1-win-x64\node.exe"

if exist "%BUNDLED%" (
  set "NODE=%BUNDLED%"
) else (
  for %%I in (node.exe) do set "NODE=%%~$PATH:I"
)

if not defined NODE (
  echo.
  echo   Не найден Node.js.
  echo   Ожидался встроенный: "%BUNDLED%"
  echo   Или установите Node.js и повторите запуск.
  echo.
  pause
  exit /b 1
)

echo.
echo   Запускаю Тайного Санту... (Ctrl+C — остановить)
"%NODE%" "%ROOT%server.js" %*
echo.
pause
