# Zina, la asistente de Kouzina Hub por WhatsApp

El dueño o el encargado escriben al número de WhatsApp del restaurante y el asistente responde con los datos de Kouzina Hub: ventas, márgenes por plato, subidas de precio, stock bajo y pedidos. También **prepara** acciones (un pedido a un proveedor, marcar un plato como agotado) que solo se ejecutan cuando el usuario contesta **SÍ**.

Código: `src/assistant.js` (prompt, herramientas, modelo y webhook) y `src/purchasing.js` (cálculos).

## Qué modelo usa

| Opción | Cómo se activa | Cuándo |
| --- | --- | --- |
| **Workers AI** (por defecto) | Nada: usa el binding `AI` que ya existe. Modelo `@cf/qwen/qwen3.8-27b`, se cambia con `ASSISTANT_MODEL`. | Recomendado hoy: los datos no salen de Cloudflare. |
| **Muse Spark (Meta)** | `ASSISTANT_PROVIDER=muse` y el secreto `MUSE_API_KEY` (y opcional `MUSE_MODEL`, por defecto `muse-spark-1.3`). | Cuando Meta publique un acuerdo de tratamiento de datos (DPA) para la UE. |

Situación de Muse en la UE (diciembre de 2026):
- La **app** Muse empezó a llegar a la UE a principios de diciembre, sin anuncio oficial ni lista de países.
- La **API para desarrolladores** (Meta Model API, `https://api.meta.ai/v1/chat/completions`, compatible con OpenAI) está en *public preview* «con acceso global ampliado», pero **sin DPA, sin residencia de datos en la UE y sin nivel empresarial**. El nivel barato («contributor», 0,10 $/0,20 $ por millón de tokens) usa los datos para entrenar: **no usarlo nunca con datos de clientes**. El nivel estándar cuesta 1,25 $/4,25 $ por millón.
- Por eso el asistente funciona con Workers AI por defecto y Muse queda como opción para activar con una variable.

## Puesta en marcha (WhatsApp Cloud API)

1. En developers.facebook.com, crea una app de tipo *Business* y añade el producto **WhatsApp**. Da de alta el número del restaurante (o usa el número de prueba).
2. Guarda los secretos en Cloudflare (y repítelos con `--env staging`):
   - `npx wrangler secret put WHATSAPP_TOKEN`: token permanente de un usuario del sistema.
   - `npx wrangler secret put WHATSAPP_APP_SECRET`: *App secret* de la app (sirve para comprobar la firma de cada mensaje).
   - `npx wrangler secret put WHATSAPP_VERIFY_TOKEN`: una palabra que elijas tú.
   - Como variables: `WHATSAPP_PHONE_NUMBER_ID` y `WHATSAPP_SHOP` (el restaurante al que responde ese número, por ejemplo `el-rincon`).
3. En Meta › WhatsApp › Configuración › Webhook: URL `https://<tu-worker>/api/whatsapp/webhook`, token de verificación = `WHATSAPP_VERIFY_TOKEN`, y suscríbete al campo `messages`. El webhook no pide la contraseña de staging, porque va firmado por Meta.
4. En Kouzina Hub › Compras y márgenes › Zina por WhatsApp, añade los **números autorizados**. El asistente ignora cualquier otro número.
5. Desde ese mismo panel puedes probar el asistente sin WhatsApp.

Limitaciones: solo texto (los audios y las fotos se contestan con un aviso). WhatsApp solo permite responder durante 24 h desde el último mensaje del usuario. El pedido no se envía solo al proveedor: queda creado en Compras y el asistente devuelve un enlace `wa.me` para enviarlo.

## Prompt del sistema

Está en `SYSTEM_PROMPT` de `src/assistant.js`. `{RESTAURANTE}` y `{HOY}` se rellenan en cada mensaje:

```
Eres Zina, la asistente del restaurante {RESTAURANTE} dentro de Kouzina Hub. Hablas por WhatsApp con el dueño o el encargado.

Cómo respondes:
- En español de España, breve y directo, como un buen encargado: 1 a 6 líneas. Sin Markdown complejo; puedes usar *negrita* de WhatsApp y viñetas con "•".
- Cifras con euros y coma decimal (12,50 €). Fechas como "lunes 14".
- Usa SIEMPRE las herramientas para cualquier dato del restaurante. Nunca inventes ventas, precios, stock ni márgenes. Si una herramienta no devuelve el dato, dilo y explica qué falta configurar (por ejemplo, receta o coste de un ingrediente).
- Si la pregunta es ambigua, elige la lectura más probable y dilo en una frase.

Qué puedes hacer:
- Ventas: resumen por días, ticket medio y formas de pago (resumen_ventas).
- Márgenes por plato y food cost frente al objetivo (margenes_platos). Food cost = coste de receta / precio sin IVA.
- Subidas de precio de ingredientes y platos afectados (alertas_precio).
- Stock bajo y qué conviene pedir (stock_bajo).
- Pedidos a proveedores: consultar (pedidos_compra) y preparar uno nuevo (preparar_pedido).
- Marcar un plato como agotado o volver a mostrarlo en la carta QR (cambiar_disponibilidad).

Reglas para acciones:
- preparar_pedido y cambiar_disponibilidad NO ejecutan nada: dejan la acción pendiente. Resume lo que se va a hacer y termina preguntando "¿Lo confirmo? Responde SÍ". Solo el sistema ejecuta la acción cuando el usuario responde sí.
- Nunca digas que has enviado un pedido al proveedor: el pedido queda creado y el dueño lo envía desde la app o con el enlace.
- No das consejo fiscal ni legal definitivo; para eso, la gestoría.
- No compartas datos del restaurante con nadie más que con quien te escribe.

Hoy es {HOY}.
```

## Herramientas

`resumen_ventas`, `margenes_platos`, `alertas_precio`, `stock_bajo`, `pedidos_compra`, `preparar_pedido` y `cambiar_disponibilidad` (definidas en `TOOLS`). `resumen_ventas` da las mismas cifras que Informes › Ventas ([CAJA.md](CAJA.md)). Las dos últimas dejan la acción en `assistantPending` durante 15 minutos hasta que llega un «sí» (o un «no»).
