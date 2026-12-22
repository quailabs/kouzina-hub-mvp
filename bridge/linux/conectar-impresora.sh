#!/bin/sh
# Une este ordenador a la red de una impresora que conserva su IP de fábrica
# (p. ej. 192.168.123.100) sin cambiar la impresora: añade a la conexión que
# da salida a internet una IP libre de esa red (/24), de la .250 a la .200.
# Con NetworkManager el cambio se guarda y sobrevive al reinicio.
#   sh conectar-impresora.sh 192.168.123.100        (pide sudo si hace falta)
# Códigos de salida: 0 hecho o ya estaba · 2 IP no válida · 3 sin red · 4 sin IP libre · 5 no se pudo añadir
HOST="$1"
case "$HOST" in 10.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|192.168.*) ;; *) echo "IP de impresora no válida: $HOST"; exit 2;; esac
NET="${HOST%.*}"; LAST="${HOST##*.}"
if ip -4 -o addr show | grep -q " inet $NET\."; then echo "Ya conectado a la red $NET.x"; exit 0; fi
DEV="$(ip route show default 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev"){print $(i+1); exit}}')"
[ -z "$DEV" ] && DEV="$(ip -o link show up | awk -F': ' '$2!="lo"{print $2; exit}')"
[ -z "$DEV" ] && { echo "No se encontró la conexión de red"; exit 3; }
IP=""
n=250
while [ $n -ge 200 ]; do
  if [ "$n" != "$LAST" ] && ! ping -c 1 -W 1 "$NET.$n" >/dev/null 2>&1; then IP="$NET.$n"; break; fi
  n=$((n-1))
done
[ -z "$IP" ] && { echo "No hay ninguna IP libre en $NET.x"; exit 4; }
SUDO=""; [ "$(id -u)" != "0" ] && [ -t 0 ] && command -v sudo >/dev/null 2>&1 && SUDO="sudo"
CON=""
command -v nmcli >/dev/null 2>&1 && CON="$(nmcli -g GENERAL.CONNECTION device show "$DEV" 2>/dev/null)"
if [ -n "$CON" ]; then
  # Primero sin sudo (NetworkManager suele permitirlo al usuario de la sesión).
  if nmcli connection modify "$CON" +ipv4.addresses "$IP/24" 2>/dev/null || { [ -n "$SUDO" ] && $SUDO nmcli connection modify "$CON" +ipv4.addresses "$IP/24"; }; then
    nmcli device reapply "$DEV" 2>/dev/null || $SUDO nmcli device reapply "$DEV" 2>/dev/null || $SUDO nmcli connection up "$CON" >/dev/null
  else exit 5; fi
else
  $SUDO ip addr add "$IP/24" dev "$DEV" || exit 5
  echo "Aviso: sin NetworkManager el cambio se pierde al reiniciar."
fi
for i in 1 2 3 4 5; do ip -4 -o addr show | grep -q " inet $NET\." && { echo "Conectado a la red de la impresora con $IP ($DEV)"; exit 0; }; sleep 1; done
exit 5
