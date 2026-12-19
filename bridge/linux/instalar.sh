#!/bin/bash
# Kouzina Local para Linux (Ubuntu, Debian, Fedora...). Ejecutar sin sudo:
#   bash linux/instalar.sh
cd "$(dirname "$0")" || exit 1
. ../common-install.sh

echo ""
echo " =============================================="
echo "   Kouzina Local - servidor del local (Linux)"
echo " =============================================="
echo ""
if [ "$(id -u)" = "0" ] && [ -z "$KZ_ALLOW_ROOT" ]; then echo " Ejecutalo con tu usuario normal, sin sudo."; exit 1; fi
if ! kz_node_ok; then
  echo " Falta Node.js 18 o superior. En Ubuntu/Debian:"
  echo "   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs"
  echo " En Fedora:  sudo dnf install nodejs"
  echo " Despues vuelve a ejecutar este instalador."
  exit 1
fi
NODE="$(command -v node)"
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/kouzina-local"
kz_copy_files "$DEST" || exit 1

if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
  UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/kouzina-local.service" <<UNIT
[Unit]
Description=Kouzina Local (servidor del local)
After=network-online.target

[Service]
ExecStart=$NODE $DEST/kouzina-local.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now kouzina-local.service >/dev/null 2>&1
  systemctl --user restart kouzina-local.service
  # Que arranque al encender, aunque nadie inicie sesion (puede pedir contrasena).
  loginctl enable-linger "$USER" >/dev/null 2>&1 || echo " Aviso: arrancara al iniciar sesion (para arrancar sin sesion: sudo loginctl enable-linger $USER)."
  LOGCMD="journalctl --user -u kouzina-local -f"
else
  # Sin systemd de usuario: arranque manual en segundo plano + autostart de escritorio.
  pkill -f "$DEST/kouzina-local.mjs" >/dev/null 2>&1
  nohup "$NODE" "$DEST/kouzina-local.mjs" >"$DEST/kouzina-local.log" 2>&1 &
  mkdir -p "$HOME/.config/autostart"
  printf '[Desktop Entry]\nType=Application\nName=Kouzina Local\nExec=%s %s\nX-GNOME-Autostart-enabled=true\n' "$NODE" "$DEST/kouzina-local.mjs" > "$HOME/.config/autostart/kouzina-local.desktop"
  LOGCMD="tail -f $DEST/kouzina-local.log"
fi

echo " Instalado en $DEST"
if kz_wait_and_show "$DEST" "$LOGCMD"; then
  if command -v ufw >/dev/null 2>&1 && sudo -n true 2>/dev/null && sudo ufw status 2>/dev/null | grep -q "Status: active"; then
    sudo ufw allow 9101/tcp >/dev/null && echo " Cortafuegos: puerto 9101 abierto para las tablets."
  elif command -v ufw >/dev/null 2>&1; then
    echo " Si usas cortafuegos (ufw), abre el puerto a las tablets:  sudo ufw allow 9101/tcp"
  fi
  echo " Impresoras USB instaladas (CUPS):"
  lpstat -e 2>/dev/null | sed 's/^/   /'
  echo " Registro: $LOGCMD"
  command -v xdg-open >/dev/null 2>&1 && xdg-open "http://127.0.0.1:$KZ_PORT" >/dev/null 2>&1 &
fi
