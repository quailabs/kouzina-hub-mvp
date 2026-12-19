#!/bin/bash
PLIST="$HOME/Library/LaunchAgents/tech.quailabs.kouzina-local.plist"
launchctl unload "$PLIST" >/dev/null 2>&1
rm -f "$PLIST"
rm -rf "$HOME/Library/Application Support/KouzinaLocal"
echo " Kouzina Local desinstalado."
echo " Los datos del local (pedidos y registro de facturas) se conservan en ~/.kouzina-local"
echo " No los borres: la normativa obliga a conservar el registro de facturacion."
read -r -p " Pulsa Intro para cerrar..." _
