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

## Instalación en Windows (5 minutos)

1. Instala la impresora en Windows con su driver, como cualquier impresora, e imprime una página de prueba desde Windows.
2. Descomprime el zip y haz **doble clic en `windows\INSTALAR.cmd`**.
   - Si falta Node.js, lo instala solo (o abre la web para descargarlo).
   - Windows pedirá permiso una vez para abrir el puerto 9101 a las tablets: acéptalo.
   - Lo deja arrancado y configurado para que se inicie solo al encender el ordenador.
   - Muestra la dirección que deben abrir las tablets y abre Kouzina en el navegador.
3. En ese ordenador, en Kouzina (`http://127.0.0.1:9101`) → Owner → **Hardware e impresoras**:
   1. Pulsa **🖨 Impresoras de este ordenador (USB)** o **🔎 Buscar impresoras de red** y asigna cada impresora a Caja, Cocina o Barra con un clic.
   2. En Caja, marca **Cajón portamonedas conectado** y pulsa **Guardar configuración**. Vale para todas las tablets.
   3. Pulsa **Probar impresión** en cada estación y **Probar cajón**.
   4. Si los tiques salen con símbolos raros en lugar de tildes, cambia *Caracteres* a WPC1252, o a "Sin tildes" si sigue igual.
   5. Pulsa **Conexión con la nube y AEAT** y pon la dirección de Kouzina en la nube y la clave de sincronización (ver abajo).
4. En cada tablet o móvil del equipo, conectado al wifi del local, abre la dirección que mostró el instalador (por ejemplo `http://192.168.1.20:9101`) y añádela a la pantalla de inicio.

Conviene darle **IP fija** al ordenador del local en el router (reserva DHCP) para que la dirección de las tablets no cambie.

Para desinstalarlo: `windows\DESINSTALAR.cmd`. Los datos (pedidos y registro de facturas) se conservan en `%USERPROFILE%\.kouzina-local`; no los borres, la normativa obliga a conservar el registro de facturación.

### Enlazar con la nube

1. En Cloudflare, añade al Worker el secreto `KOUZINA_HUB_SECRET` (una clave larga inventada): `wrangler secret put KOUZINA_HUB_SECRET`.
2. En el servidor del local → **Conexión con la nube y AEAT**, pon la dirección de la nube y esa misma clave. Si la nube está protegida con contraseña (staging), usa `https://usuario:contraseña@dirección` (usuario: variable `STAGING_USER`, por defecto `kouzina-staging`).
3. Reinicia el servidor del local (o el ordenador).

En la primera conexión, el local **se trae de la nube** la carta, las mesas, los pedidos abiertos y la numeración y huella de las facturas, para seguir la misma cadena. Desde ese momento:

- La nube pasa a ser **copia**: se ve y se pueden recibir pedidos QR, pero **cobrar y facturar solo se hace en el local** (la nube responde "Este local cobra y factura desde su servidor local").
- Los pedidos QR que llegan a la nube se guardan en un buzón y el local los recoge cada 5 segundos mientras haya internet.
- Las facturas se remiten a la AEAT **desde el local**, con el certificado instalado en ese ordenador. Si no hay internet, quedan en cola y se envían al volver.

Los códigos QR que se generan desde el servidor del local apuntan a la nube, porque los clientes piden desde su móvil por internet.

### Si algo no funciona

| Síntoma | Solución |
|---|---|
| Las tablets no abren la dirección | Deben estar en el **mismo wifi** que el ordenador (no en el wifi de invitados). Revisa que el ordenador esté encendido y que Windows dejó abrir el puerto 9101 (Firewall de Windows → regla "Kouzina Local"). |
| "La cola no acepta trabajos RAW" | Reinstala la impresora con el driver del fabricante o con "Generic / Text Only" (Panel de control → Impresoras → Agregar → Puerto USB001). |
| Sale el tique pero no abre el cajón | El cajón debe ir enchufado a la impresora de **Caja**, en el conector DK. Revisa que el cable sea el del cajón y no un cable de teléfono. |
| No encuentra impresoras de red | La impresora debe estar en el mismo router. Imprime su hoja de configuración (normalmente se mantiene pulsado FEED al encenderla) para ver su IP y escríbela a mano. |
| "Nube: sin conexión" | Sin internet el local sigue funcionando. Si hay internet, revisa la dirección y la clave en **Conexión con la nube y AEAT**. |

## macOS / Linux

`node kouzina-local.mjs` (Node 18+). Las impresoras USB se usan a través de CUPS (`lp -o raw`). Los datos se guardan en `~/.kouzina-local/<local>`.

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
