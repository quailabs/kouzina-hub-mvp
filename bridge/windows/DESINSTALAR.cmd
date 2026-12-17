@echo off
taskkill /FI "WINDOWTITLE eq Kouzina Print Bridge*" /F >nul 2>nul
taskkill /FI "WINDOWTITLE eq Kouzina Local*" /F >nul 2>nul
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Kouzina Print Bridge.cmd" >nul 2>nul
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Kouzina Local.cmd" >nul 2>nul
rmdir /S /Q "%LOCALAPPDATA%\KouzinaBridge" >nul 2>nul
echo Kouzina Local desinstalado.
echo Los datos del local (pedidos y registro de facturas) se conservan en %USERPROFILE%\.kouzina-local
echo No los borres: la normativa obliga a conservar el registro de facturacion.
pause
