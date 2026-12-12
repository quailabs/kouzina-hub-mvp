# Kouzina Print Bridge

Servicio local para que Kouzina Hub imprima en **impresoras de red** (Ethernet/Wi-Fi, ESC/POS RAW en el puerto 9100). Las impresoras USB/serie no lo necesitan: imprimen directamente desde Chrome/Edge con Web Serial.

## Instalación (una vez por local)

1. Instala Node.js 18 o superior en un ordenador del local que esté siempre encendido durante el servicio (puede ser el mismo de la caja).
2. Copia esta carpeta y arranca:
   ```
   node kouzina-print-bridge.mjs
   ```
3. Copia el **código de vinculación** que aparece en pantalla.
4. En Kouzina Hub → Owner → *Hardware e impresoras*:
   - En cada estación de red: conexión "Ethernet / Wi-Fi", IP de la impresora (fíjala por DHCP en el router) y puerto 9100.
   - En *Kouzina Print Bridge*: dirección `http://127.0.0.1:9101` y el código. Pulsa *Comprobar conexión* y *Guardar configuración*.
   - Chrome puede pedir permiso para "acceder a dispositivos de la red local": acéptalo.
5. Pulsa *Probar impresión* en cada estación.

Para que arranque solo: en Windows, crea una tarea programada "Al iniciar sesión" con `node C:\ruta\kouzina-print-bridge.mjs`; en macOS/Linux, un servicio launchd/systemd.

## Variables opcionales

| Variable | Por defecto | Uso |
|---|---|---|
| `KOUZINA_BRIDGE_PORT` | `9101` | Puerto local |
| `KOUZINA_BRIDGE_HOST` | `127.0.0.1` | Solo cambia si las tablets deben imprimir a través de este ordenador (entonces usa `0.0.0.0` y pon su IP en las tablets) |
| `KOUZINA_ALLOWED_ORIGINS` | (todas) | Lista separada por comas de webs autorizadas, p. ej. `https://kouzina-hub-mvp.example.workers.dev` |
| `KOUZINA_BRIDGE_CONFIG` | `~/.kouzina-print-bridge.json` | Dónde se guarda el código |

## Seguridad

- Exige el código de vinculación en cada petición.
- Solo envía a IP privadas (10.x, 172.16–31.x, 192.168.x): no sirve como pasarela hacia Internet.
- Cola por impresora y 3 reintentos con espera creciente (impresora sin papel o reiniciándose).

## Pruebas

`node test-bridge.mjs` simula una impresora TCP y comprueba autenticación, CORS/Private Network Access, envío, bloqueo de IP públicas y reintentos.
