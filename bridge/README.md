# Kouzina Local (servidor del local) y Print Bridge

Kouzina Local se instala **una vez** en el ordenador de la barra o la caja y lo convierte en el **servidor del local**:

- **Funciona sin internet.** Pedidos, cobros, cuentas y facturas simplificadas (VERI\*FACTU) se guardan en ese ordenador. Si se cae internet, el local sigue trabajando igual.
- **Imprime y abre el cajón él mismo, por la red del local.** Comandas de cocina, facturas y cajón no pasan nunca por internet ni dependen de tener una pantalla abierta.
- **Las tablets y los móviles del equipo** se conectan a ese ordenador por el wifi del local (`http://IP-del-ordenador:9101`).
- **Cuando vuelve internet, se sincroniza solo con la nube**: recoge los pedidos QR de los clientes (y los imprime en cocina), sube la copia para la vista Owner y remite las facturas pendientes a la AEAT.

Impresoras admitidas:

- **De red** (cable al router o wifi, puerto 9100).
- **USB instaladas en el ordenador** (Windows o Mac, con su driver). Es lo más habitual con Epson, Star, Bixolon o las chinas de 80 mm.
- **Cajón portamonedas** enchufado a la impresora de tickets (conector tipo teléfono, RJ11/RJ12).

## Ejecutable de cada cliente

La [fábrica](../fabrica/README.md) saca un ejecutable por restaurante para Windows, Mac y Linux, con su nombre, icono, carta y datos fiscales. No necesita instalar nada más y trae sus instrucciones en `LEEME.txt`. Lo que sigue describe el instalador genérico y la puesta en marcha, que es la misma en todos.

## Instalación en Windows (5 minutos)

(Mac y Linux, más abajo.)

1. Instala la impresora en Windows con su driver, como cualquier impresora, e imprime una página de prueba desde Windows.
2. Descarga **`KouzinaLocal.exe`** y haz **doble clic**. No hace falta instalar nada más: lleva Node.js dentro.
   - Como el programa aún no está firmado, Windows puede mostrar «Windows protegió su PC». Pulsa **Más información → Ejecutar de todas formas**.
   - Windows pedirá permiso una vez para abrir el puerto 9101 a las tablets: acéptalo.
   - Lo deja arrancado y configurado para que se inicie solo al encender el ordenador.
   - Muestra la dirección que deben abrir las tablets y abre Kouzina en el navegador.
   - Para actualizar, ejecuta el `KouzinaLocal.exe` nuevo: cierra la versión anterior (aunque siga en segundo plano) y se instala junto a ella con su propio nombre (`KouzinaLocal-<compilación>.exe`), así nunca choca con un archivo en uso. La ventana muestra la compilación para saber qué versión corre. Los datos se conservan.
   - Para desinstalarlo: Configuración de Windows → Aplicaciones → Kouzina Local → Desinstalar, o `KouzinaLocal.exe --desinstalar`.
   - Alternativa sin .exe: descomprime el zip y haz doble clic en `windows\INSTALAR.cmd` (instala Node.js si falta).
3. En ese ordenador, en Kouzina (`http://127.0.0.1:9101`) → Owner → **Hardware e impresoras**:
   1. Pulsa **🖨 Impresoras de este ordenador (USB)** o **🔎 Buscar impresoras de red** y asigna cada impresora a Caja, Cocina o Barra con un clic.
   - **Impresora con IP de fábrica de otra red** (por ejemplo la Premier ITP-83 B, que trae 192.168.123.100): no hace falta cambiarla. Imprime su hoja de prueba (mantén pulsado FEED al encenderla), escribe esa IP a mano y guarda. Kouzina conecta el ordenador a esa red y Windows pide permiso una vez. También lo hace al arrancar y al pulsar «Probar impresión» en este ordenador. Funciona en Windows y en Linux (con NetworkManager: Ubuntu, Mint, Fedora…; si hace falta, el escritorio pide la contraseña). A mano en Linux: `sh ~/.local/share/kouzina-local/conectar-impresora.sh 192.168.123.100`. En Mac, cambia la IP de la impresora a la red del router.
   2. En Caja, marca **Cajón portamonedas conectado** y pulsa **Guardar configuración**. Vale para todas las tablets.
   3. Pulsa **Probar impresión** en cada estación y **Probar cajón**.
   4. Si los tiques salen con símbolos raros en lugar de tildes, cambia *Caracteres* a WPC1252, o a "Sin tildes" si sigue igual.
   5. Pulsa **Conexión con la nube y AEAT** y pon la dirección de Kouzina en la nube y la clave de sincronización (ver abajo).
4. En cada tablet o móvil del equipo, conectado al wifi del local, abre la dirección que mostró el instalador (por ejemplo `http://192.168.1.20:9101`) y añádela a la pantalla de inicio.

Conviene darle **IP fija** al ordenador del local en el router (reserva DHCP) para que la dirección de las tablets no cambie.

Para desinstalarlo: `windows\DESINSTALAR.cmd`. Los datos (pedidos y registro de facturas) se conservan en `%USERPROFILE%\.kouzina-local`; no los borres, la normativa obliga a conservar el registro de facturación.

### Enlazar con la nube

1. En Cloudflare, añade al Worker el secreto `KOUZINA_HUB_SECRET` (una clave larga inventada): `npx wrangler secret put KOUZINA_HUB_SECRET --env staging` (sin `--env staging` si es la web de producción).
2. En el servidor del local → **Conexión con la nube y AEAT**, pon la dirección de la nube y esa misma clave. Si la nube está protegida con contraseña (staging), usa `https://usuario:contraseña@dirección` (usuario: variable `STAGING_USER`, por defecto `kouzina-staging`).
3. Reinicia el servidor del local (o el ordenador).

En la primera conexión, el local **se trae de la nube** la carta, las mesas, los pedidos abiertos y la numeración y huella de las facturas, para seguir la misma cadena. Desde ese momento:

- La nube pasa a ser **copia**: se ve y se pueden recibir pedidos QR, pero **cobrar y facturar solo se hace en el local** (la nube responde "Este local cobra y factura desde su servidor local").
- Los pedidos QR que llegan a la nube se guardan en un buzón y el local los recoge cada 5 segundos mientras haya internet.
- Las ventas y los cortes de caja se copian a la nube, que dice si le falta algo por llegar ([docs/CAJA.md](../docs/CAJA.md)). Hace falta que la nube publicada sea la 2.2 o posterior.
- Las facturas se remiten a la AEAT **desde el local**, con el certificado instalado en ese ordenador. Si no hay internet, quedan en cola y se envían al volver.

Los códigos QR que se generan desde el servidor del local apuntan a la nube, porque los clientes piden desde su móvil por internet. Sin nube, apuntan a este ordenador: solo los abre quien esté conectado al wifi del local, y hay que volver a imprimirlos si el ordenador cambia de dirección. La ventana del QR lo avisa.

### Si algo no funciona

| Síntoma | Solución |
|---|---|
| Las tablets no abren la dirección | Deben estar en el **mismo wifi** que el ordenador (no en el wifi de invitados). Revisa que el ordenador esté encendido y que Windows dejó abrir el puerto 9101 (Firewall de Windows → regla "Kouzina Local"). |
| "La cola no acepta trabajos RAW" | Reinstala la impresora con el driver del fabricante o con "Generic / Text Only" (Panel de control → Impresoras → Agregar → Puerto USB001). |
| «No salió por la impresora: comanda de M6…» | Mira que la impresora esté encendida, con papel y conectada, y pulsa **Volver a imprimir** en cualquier aparato: sale todo lo pendiente, una vez. **Descartar** quita el aviso sin imprimir. «Quizá a medias» quiere decir que se cortó cuando ya había empezado: mira el papel antes de repetirlo. La lista se vacía si se reinicia el servidor. No se detecta la falta de papel, ni un fallo de una impresora USB en Windows, que se queda en su cola. |
| Un móvil dice «Sin conexión con el ordenador del local» | Se puede seguir apuntando: se guarda en ese móvil y se envía al volver. Revisa que esté en el wifi del local y que el ordenador esté encendido. |
| Sale el tique pero no abre el cajón | El cajón debe ir enchufado a la impresora de **Caja**, en el conector DK. Revisa que el cable sea el del cajón y no un cable de teléfono. |
| No encuentra impresoras de red | La impresora debe estar en el mismo router. Imprime su hoja de configuración (normalmente se mantiene pulsado FEED al encenderla) para ver su IP y escríbela a mano. |
| "Nube: sin conexión" | Sin internet el local sigue funcionando. Si hay internet, revisa la dirección y la clave en **Conexión con la nube y AEAT**. |

## Instalación en Mac

1. Instala la impresora en el Mac (Ajustes del Sistema → Impresoras y escáneres) e imprime una página de prueba.
2. Descomprime el zip y haz doble clic en **`mac/INSTALAR.command`**. Si macOS dice que es de un desarrollador no identificado: clic derecho → **Abrir** → **Abrir**.
   - Si falta Node.js, lo instala con Homebrew o abre la web para descargarlo (versión LTS, `.pkg`).
   - Queda como servicio del usuario: arranca al iniciar sesión y se reinicia solo si se cae.
   - Si macOS pregunta si "node" puede aceptar conexiones entrantes, pulsa **Permitir** (es lo que deja entrar a las tablets).
3. Sigue desde el paso 3 de Windows. Evita que el Mac entre en reposo mientras el local está abierto.

Desinstalar: `mac/DESINSTALAR.command`. Registro: `~/Library/Logs/KouzinaLocal.log`.

## Instalación en Linux

```bash
bash linux/instalar.sh      # con tu usuario, sin sudo
```

Necesita Node.js 18 o superior (el instalador indica cómo instalarlo si falta). Queda como servicio de usuario de systemd (`journalctl --user -u kouzina-local -f` para ver el registro) o, sin systemd, con arranque automático del escritorio. Si usas `ufw`: `sudo ufw allow 9101/tcp`. Las impresoras USB se usan a través de CUPS (`lp -o raw`). Desinstalar: `bash linux/desinstalar.sh`.

En los tres sistemas los datos se guardan en `~/.kouzina-local/<local>` (en Windows, `%USERPROFILE%\.kouzina-local`).

## Solo Print Bridge (sin servidor del local)

`kouzina-print-bridge.mjs` sigue disponible para quien use Kouzina solo desde la nube e imprima desde el navegador de un ordenador (código de vinculación en Hardware e impresoras). Kouzina Local ya incluye el Print Bridge en el mismo puerto.

## Variables opcionales

| Variable | Por defecto | Uso |
|---|---|---|
| `KOUZINA_BRIDGE_PORT` | `9101` | Puerto |
| `KOUZINA_BRIDGE_HOST` | `0.0.0.0` (Local) / `127.0.0.1` (solo Bridge) | Interfaz de escucha |
| `KOUZINA_DATA_DIR` | `~/.kouzina-local/<local>` | Datos del local |
| `KOUZINA_BRIDGE_CONFIG` | `~/.kouzina-print-bridge.json` | Configuración (código de vinculación, nube, certificado) |

## Seguridad

- La configuración de la nube y del certificado solo se puede ver y cambiar desde el propio ordenador, no desde las tablets.
- La nube exige la clave `KOUZINA_HUB_SECRET` para el buzón y la copia.
- Solo imprime en IP privadas o en impresoras instaladas en el ordenador. Una cola por impresora, con reintentos.
- Pendiente: la app todavía no tiene usuarios ni roles, así que cualquiera conectado al wifi del equipo puede usarla. Usa un wifi de personal separado del de clientes.

## Pruebas

`node test-bridge.mjs` y `node ../test/local.test.mjs` (sin internet, impresión, cajón, facturas, sincronización y reinicio).

## Construir los ejecutables

`node fabrica` abre el panel para sacar los de cada cliente ([guía](../fabrica/README.md)). El instalador genérico de Windows sale con `node bridge/windows/build-exe.mjs`, que deja `dist/KouzinaLocal.exe`; el flujo «Instalador Windows» de GitHub Actions lo construye y prueba en cada cambio (artefacto `KouzinaLocal-windows`).

`instalador.cjs` es el arranque de todos los ejecutables: se copia en la carpeta del usuario, deja el servidor arrancando solo y sirve la app. `perfil.mjs` decide qué se toma del perfil del cliente y qué manda lo que ya hay en el ordenador.
