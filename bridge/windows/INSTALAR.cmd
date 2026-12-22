@echo off
chcp 65001 >nul
title Kouzina Local - Instalacion
echo.
echo  ==============================================
echo    Kouzina Local - servidor del local
echo    (TPV sin internet + impresoras + cajon)
echo  ==============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo  Falta Node.js. Intentando instalarlo con winget...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  set "PATH=%PATH%;%ProgramFiles%\nodejs"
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
set "SRC=%~dp0.."
set "DEST=%LOCALAPPDATA%\KouzinaBridge"
if not exist "%DEST%" mkdir "%DEST%"

rem Programa: servidor, Print Bridge, app y logica del TPV
copy /Y "%SRC%\kouzina-local.mjs" "%DEST%\" >nul
copy /Y "%SRC%\kouzina-print-bridge.mjs" "%DEST%\" >nul
copy /Y "%SRC%\netjoin.mjs" "%DEST%\" >nul
if exist "%SRC%\app" (robocopy "%SRC%\app" "%DEST%\app" /MIR /NFL /NDL /NJH /NJS /NP >nul) else (robocopy "%SRC%\..\public" "%DEST%\app" /MIR /NFL /NDL /NJH /NJS /NP >nul)
if exist "%SRC%\src" (robocopy "%SRC%\src" "%DEST%\src" /MIR /NFL /NDL /NJH /NJS /NP >nul) else (robocopy "%SRC%\..\src" "%DEST%\src" /MIR /NFL /NDL /NJH /NJS /NP >nul)
if not exist "%DEST%\app\index.html" (
  echo  ERROR: no se encontraron los archivos de la app. Descomprime el zip completo y vuelve a intentarlo.
  pause
  exit /b 1
)

rem Las tablets del local entran por el puerto 9101 (pide permiso de administrador una vez)
netsh advfirewall firewall show rule name="Kouzina Local" >nul 2>nul
if errorlevel 1 (
  echo  Windows pedira permiso para abrir el puerto 9101 a las tablets del local. Acepta.
  powershell -NoProfile -Command "Start-Process netsh -Verb RunAs -Wait -ArgumentList 'advfirewall firewall add rule name=\"Kouzina Local\" dir=in action=allow protocol=TCP localport=9101 profile=private,domain'" >nul 2>nul
)

rem Arranque automatico al iniciar sesion (ventana minimizada). Sustituye al Print Bridge 1.x.
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
del "%STARTUP%\Kouzina Print Bridge.cmd" >nul 2>nul
> "%STARTUP%\Kouzina Local.cmd" (
  echo @echo off
  echo start "Kouzina Local" /min node "%DEST%\kouzina-local.mjs"
)

rem Parar una copia anterior y arrancar la nueva
taskkill /FI "WINDOWTITLE eq Kouzina Print Bridge*" /F >nul 2>nul
taskkill /FI "WINDOWTITLE eq Kouzina Local*" /F >nul 2>nul
start "Kouzina Local" /min node "%DEST%\kouzina-local.mjs"
timeout /t 2 >nul

echo.
echo  Instalado en %DEST%
echo  Arrancara solo cada vez que se encienda el ordenador.
echo.
echo  1) EN ESTE ORDENADOR abre en Chrome:  http://127.0.0.1:9101
echo     Owner - Hardware e impresoras: asigna las impresoras y marca el cajon.
echo.
echo  2) TABLETS Y MOVILES DEL EQUIPO (mismo wifi) abren:
node "%DEST%\kouzina-local.mjs" --show-urls
echo.
echo  3) Para sincronizar con la nube: Hardware e impresoras -
echo     "Conexion con la nube y AEAT" (desde este ordenador).
echo.
echo  Impresoras instaladas en este ordenador:
powershell -NoProfile -Command "Get-Printer | Select-Object -ExpandProperty Name"
echo.
start "" http://127.0.0.1:9101
pause
