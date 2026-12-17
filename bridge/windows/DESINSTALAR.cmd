@echo off
taskkill /FI "WINDOWTITLE eq Kouzina Print Bridge*" /F >nul 2>nul
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Kouzina Print Bridge.cmd" >nul 2>nul
rmdir /S /Q "%LOCALAPPDATA%\KouzinaBridge" >nul 2>nul
echo Kouzina Print Bridge desinstalado.
pause
