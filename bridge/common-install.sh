# Funciones compartidas por los instaladores de Mac y Linux (no se ejecuta solo).
# Uso: . common-install.sh ; kz_check_node ; kz_copy_files "$DEST"

KZ_HERE="$(pwd)"  # los instaladores hacen cd a su carpeta antes de cargar esto
KZ_SRC="$(cd "$KZ_HERE/.." && pwd)"
KZ_PORT="${KOUZINA_BRIDGE_PORT:-9101}"

kz_node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  [ "$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)" -ge 18 ]
}

kz_copy_dir() { # origen destino
  rm -rf "$2" && mkdir -p "$2" && cp -R "$1/." "$2/"
}

kz_copy_files() { # destino
  dest="$1"
  mkdir -p "$dest"
  cp "$KZ_SRC/kouzina-local.mjs" "$KZ_SRC/kouzina-print-bridge.mjs" "$KZ_SRC/netjoin.mjs" "$KZ_SRC/xades.mjs" "$dest/"
  [ -f "$KZ_SRC/linux/conectar-impresora.sh" ] && cp "$KZ_SRC/linux/conectar-impresora.sh" "$dest/"
  if [ -d "$KZ_SRC/app" ]; then kz_copy_dir "$KZ_SRC/app" "$dest/app"; else kz_copy_dir "$KZ_SRC/../public" "$dest/app"; fi
  if [ -d "$KZ_SRC/src" ]; then kz_copy_dir "$KZ_SRC/src" "$dest/src"; else kz_copy_dir "$KZ_SRC/../src" "$dest/src"; fi
  if [ ! -f "$dest/app/index.html" ] || [ ! -f "$dest/src/worker.js" ]; then
    echo " ERROR: faltan archivos de la app. Descomprime el zip completo y vuelve a intentarlo."
    return 1
  fi
}

kz_wait_and_show() { # carpeta instalada
  i=0
  while [ $i -lt 20 ]; do
    curl -fsS "http://127.0.0.1:$KZ_PORT/api/hub/info" >/dev/null 2>&1 && break
    sleep 0.5; i=$((i+1))
  done
  if curl -fsS "http://127.0.0.1:$KZ_PORT/api/hub/info" >/dev/null 2>&1; then
    echo ""
    echo " Kouzina Local esta funcionando."
    echo ""
    echo " 1) EN ESTE ORDENADOR abre:  http://127.0.0.1:$KZ_PORT"
    echo "    Owner > Hardware e impresoras: asigna las impresoras y marca el cajon."
    echo ""
    echo " 2) TABLETS Y MOVILES DEL EQUIPO (mismo wifi) abren:"
    node "$1/kouzina-local.mjs" --show-urls
    echo ""
    echo " 3) Para sincronizar con la nube: Hardware e impresoras >"
    echo "    \"Conexion con la nube y AEAT\" (desde este ordenador)."
    echo ""
    return 0
  fi
  echo " No ha arrancado. Revisa el registro: $2"
  return 1
}
