#!/bin/bash
DEST="${XDG_DATA_HOME:-$HOME/.local/share}/kouzina-local"
systemctl --user disable --now kouzina-local.service >/dev/null 2>&1
rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/kouzina-local.service" "$HOME/.config/autostart/kouzina-local.desktop"
systemctl --user daemon-reload >/dev/null 2>&1
pkill -f "$DEST/kouzina-local.mjs" >/dev/null 2>&1
rm -rf "$DEST"
echo " Kouzina Local desinstalado."
echo " Los datos del local (pedidos y registro de facturas) se conservan en ~/.kouzina-local"
echo " No los borres: la normativa obliga a conservar el registro de facturacion."
