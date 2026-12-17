@echo off
chcp 65001 >nul
title Kouzina Print Bridge - Instalacion
echo.
echo  ==============================================
echo    Kouzina Print Bridge - instalacion
echo  ==============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo  Falta Node.js. Intentando instalarlo con winget...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  where node >nul 2>nul
  if errorlevel 1 (
    echo.
    echo  No se pudo instalar automaticamente.
    echo  Descarga Node.js LTS desde https://nodejs.org , instalalo y vuelve a abrir este archivo.
    start "" https://nodejs.org/es/download
    pause
    exit /b 1
  )
)
set "DEST=%LOCALAPPDATA%\KouzinaBridge"
if not exist "%DEST%" mkdir "%DEST%"
copy /Y "%~dp0..\kouzina-print-bridge.mjs" "%DEST%\kouzina-print-bridge.mjs" >nul
if errorlevel 1 copy /Y "%~dp0kouzina-print-bridge.mjs" "%DEST%\kouzina-print-bridge.mjs" >nul

rem Arranque automatico al iniciar sesion (ventana minimizada)
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
> "%STARTUP%\Kouzina Print Bridge.cmd" (
  echo @echo off
  echo start "Kouzina Print Bridge" /min node "%DEST%\kouzina-print-bridge.mjs"
)

rem Parar una copia anterior y arrancar la nueva
taskkill /FI "WINDOWTITLE eq Kouzina Print Bridge*" /F >nul 2>nul
start "Kouzina Print Bridge" /min node "%DEST%\kouzina-print-bridge.mjs"

echo.
echo  Instalado en %DEST%
echo  Arrancara solo cada vez que se encienda el ordenador.
echo.
echo  CODIGO DE VINCULACION (copialo en Kouzina Hub - Hardware e impresoras):
echo.
node "%DEST%\kouzina-print-bridge.mjs" --show-token
echo.
echo  Impresoras instaladas en este ordenador:
powershell -NoProfile -Command "Get-Printer | Select-Object -ExpandProperty Name"
echo.
pause
