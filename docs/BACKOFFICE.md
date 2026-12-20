# Back-office: compras, inventario, escandallos y Zina

Todo vive en **Inventario y compras** (Owner) y funciona con conexión a internet. La lectura de albaranes por foto y el análisis de Zina necesitan IA.

## IA con tu propia clave (Configuración › IA)

| Proveedor | Modelo por defecto | Dónde sacar la clave |
|---|---|---|
| Claude (Anthropic) | `claude-sonnet-5-5` | https://console.anthropic.com/settings/keys |
| OpenAI | `gpt-6.2-sol` | https://platform.openai.com/api-keys |
| Google Gemini | `gemini-3.8-flash` | https://aistudio.google.com/apikey |

- El modelo se puede cambiar a mano (por ejemplo `claude-haiku-5-5` para gastar menos). Al guardar se hace una petición mínima para comprobar clave y modelo.
- La clave se guarda en el almacenamiento del restaurante **fuera del estado**: no viaja a las tablets, a la carta ni en la copia a la nube. La API solo devuelve los 4 últimos caracteres.
- Sin clave se usa Workers AI (`@cf/qwen/qwen3.8-27b`) si el binding `AI` existe.
- Con Kouzina Local, la clave se pone en el propio servidor del local (las peticiones salen desde ahí cuando hay internet).
- La conversación de Zina por WhatsApp sigue con Workers AI o Muse (ver ASISTENTE.md); el análisis del panel usa la clave configurada.

## Albaranes

- **Recibir** un pedido compara lo pedido con la foto del albarán (faltas, sobras, precio distinto) y prepara la reclamación.
- **Registrar albarán** sirve para lo que llega sin pedido: la IA transcribe las líneas, cada una se asigna a un producto del inventario (o «＋ Producto nuevo») y al guardar se suman existencias y se actualizan costes. Si el total calculado no cuadra con el del albarán se marca.
- Las unidades se convierten (g↔kg, ml↔cl↔l, uds/botellas). El precio por unidad del albarán se pasa a la unidad del coste del producto.

## Inventario

- **Valor en stock** = existencias × coste.
- **Merma**: cantidad, unidad y motivo; descuenta stock y guarda el coste.
- **Recuento**: lo contado sustituye al stock teórico (compras − ventas − mermas) y se guarda la diferencia en euros.
- **Rendimiento (%)**: parte aprovechable tras limpiar o cocinar (patata pelada 80 %). Encarece el coste del escandallo y lo que descuenta cada venta.

## Escandallos y margen

- Cada venta cobrada descuenta del stock los ingredientes de la receta del plato (las botellas por ml). Sin receta, se mantiene el descuento por «producto de carta asociado».
- PVP sugerido = coste / food cost objetivo × (1 + IVA), redondeado a 0,10 € hacia arriba.
- Ingeniería de menú (método Kasavana-Smith, 30 días): popular si vende ≥ 70 % de la cuota media; rentable si su margen ≥ margen medio ponderado.

## Pedidos a proveedores

Kouzina Hub escribe el mensaje y el usuario lo envía: WhatsApp abre `wa.me` con el texto (si el proveedor no tiene número, se elige el contacto en WhatsApp) y Correo abre el programa de correo con asunto y cuerpo. Al pulsarlos el pedido pasa a «Enviado».

## Zina recomienda

Reglas con datos reales (no IA), en `src/zina.js`, ordenadas por prioridad e impacto en euros. `GET /api/backoffice` las devuelve junto con la ingeniería de menú y las compras del mes. «Pedir análisis a Zina» (`POST /api/ai/zina`) las redacta con la IA configurada sin inventar cifras. Por WhatsApp: «¿qué me recomiendas?».
