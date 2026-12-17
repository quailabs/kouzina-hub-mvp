# Kouzina Print Bridge

Programa pequeño que se instala **una vez** en el ordenador de la barra o la caja. Recibe los tiques de Kouzina Hub y los manda a:

- **Impresoras de red** (cable al router o wifi, puerto 9100).
- **Impresoras USB instaladas en el ordenador** (Windows o Mac, con su driver). Es lo más habitual con Epson, Star, Bixolon o las chinas de 80 mm.
- **Cajón portamonedas** enchufado a la impresora de tickets (conector tipo teléfono, RJ11/RJ12). Se abre con el mismo canal que la impresora.

## Instalación en Windows (5 minutos)

1. Instala la impresora en Windows con su driver, como cualquier impresora, e imprime una página de prueba desde Windows.
2. Copia esta carpeta `bridge` al ordenador y haz **doble clic en `windows\INSTALAR.cmd`**.
   - Si falta Node.js, lo instala solo (o abre la web para descargarlo).
   - Deja el Bridge arrancado y configurado para que se inicie solo al encender el ordenador.
   - Muestra el **código de vinculación** y la lista de impresoras instaladas.
3. En ese mismo ordenador, abre Kouzina Hub en **Chrome o Edge** → Owner → **Hardware e impresoras**:
   1. En *Kouzina Print Bridge*, pega el código y pulsa **Comprobar conexión**. Si Chrome pide permiso para "acceder a dispositivos de tu red local", acéptalo.
   2. Pulsa **🖨 Impresoras de este ordenador (USB)** o **🔎 Buscar impresoras de red** y asigna cada impresora a Caja, Cocina o Barra con un clic.
   3. En Caja, marca **Cajón portamonedas conectado** y pulsa **Guardar configuración**.
   4. Pulsa **Probar impresión** en cada estación y **Probar cajón**.
   5. Si los tiques salen con símbolos raros en lugar de tildes, cambia *Caracteres* a WPC1252, o a "Sin tildes" si sigue igual.
4. En el dispositivo que debe imprimir las comandas, marca **Imprimir automáticamente las comandas de cocina desde este dispositivo**.

Para desinstalarlo: `windows\DESINSTALAR.cmd`.

### Si algo no imprime

| Síntoma | Solución |
|---|---|
| "No se encuentra Kouzina Print Bridge" | El Bridge no está arrancado: vuelve a ejecutar `INSTALAR.cmd`. Chrome debe estar en el **mismo ordenador** que el Bridge. |
| "La cola no acepta trabajos RAW" | Reinstala la impresora con el driver del fabricante o con "Generic / Text Only" (Panel de control → Impresoras → Agregar → Puerto USB001). |
| Sale el tique pero no abre el cajón | El cajón debe ir enchufado a la impresora de **Caja**, en el conector DK. Revisa que el cable sea el del cajón y no un cable de teléfono. |
| No encuentra impresoras de red | La impresora debe estar en el mismo router. Imprime su hoja de configuración (normalmente se mantiene pulsado FEED al encenderla) para ver su IP y escríbela a mano. |

## macOS / Linux

`node kouzina-print-bridge.mjs` (Node 18+). Las impresoras USB se usan a través de CUPS (`lp -o raw`).

## Variables opcionales

| Variable | Por defecto | Uso |
|---|---|---|
| `KOUZINA_BRIDGE_PORT` | `9101` | Puerto local |
| `KOUZINA_BRIDGE_HOST` | `127.0.0.1` | Usa `0.0.0.0` solo si las tablets deben imprimir a través de este ordenador; en ese caso pon su IP en las tablets |
| `KOUZINA_ALLOWED_ORIGINS` | (todas) | Webs autorizadas, separadas por comas |
| `KOUZINA_BRIDGE_CONFIG` | `~/.kouzina-print-bridge.json` | Dónde se guarda el código de vinculación, que se mantiene entre reinicios |

## Seguridad

- Exige el código de vinculación en cada petición y solo escucha en el propio ordenador.
- Solo imprime en IP privadas o en impresoras que estén instaladas en el ordenador.
- Tiene una cola por impresora y reintenta los envíos fallidos.

## Pruebas

`node test-bridge.mjs`
