#!/bin/bash
# Kouzina Local para Mac: doble clic. Si macOS dice que es de un desarrollador
# no identificado: clic derecho > Abrir > Abrir.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
. ../common-install.sh

echo ""
echo " =============================================="
echo "   Kouzina Local - servidor del local (Mac)"
echo "   (TPV sin internet + impresoras + cajon)"
echo " =============================================="
echo ""

if ! kz_node_ok; then
  if command -v brew >/dev/null 2>&1; then
    echo " Falta Node.js. Instalandolo con Homebrew..."
    brew install node
  fi
  if ! kz_node_ok; then
    echo " Falta Node.js 18 o superior."
    echo " Se abre la web de descarga: instala la version LTS (.pkg) y vuelve a abrir este archivo."
    open "https://nodejs.org/es/download"
    read -r -p " Pulsa Intro para cerrar..." _
    exit 1
  fi
fi
NODE="$(command -v node)"

DEST="$HOME/Library/Application Support/KouzinaLocal"
LOG="$HOME/Library/Logs/KouzinaLocal.log"
kz_copy_files "$DEST" || { read -r -p " Pulsa Intro para cerrar..." _; exit 1; }

# Servicio de usuario: arranca al iniciar sesion y se reinicia si se cae.
PLIST="$HOME/Library/LaunchAgents/tech.quailabs.kouzina-local.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>tech.quailabs.kouzina-local</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DEST/kouzina-local.mjs</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
PL
launchctl unload "$PLIST" >/dev/null 2>&1
launchctl load -w "$PLIST"

echo " Instalado en $DEST"
echo " Arrancara solo cada vez que inicies sesion en este Mac."
echo " Si macOS pregunta si 'node' puede aceptar conexiones entrantes, pulsa Permitir"
echo " (es lo que deja entrar a las tablets)."
if kz_wait_and_show "$DEST" "$LOG"; then
  echo " Impresoras instaladas en este Mac:"
  lpstat -e 2>/dev/null | sed 's/^/   /'
  echo ""
  echo " Consejo: en Ajustes del Sistema > Bateria/Energia, evita que el Mac entre en reposo"
  echo " mientras el local esta abierto; si duerme, las tablets no pueden trabajar."
  open "http://127.0.0.1:$KZ_PORT"
fi
read -r -p " Pulsa Intro para cerrar..." _
