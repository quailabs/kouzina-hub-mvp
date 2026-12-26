# Kouzina Hub MVP

MVP PWA para un restaurante pequeño, basado en los archivos de alcance QR Ordering Light y el prototipo Owner/Team.

## Qué incluye

- Vista Team con plano de mesas en ventanas, separadas por zona (Sala/Terraza).
- Acceso a la carta QR de cada mesa y a la opción para recoger.
- Gestión básica para añadir o retirar mesas libres.
- Tótem de recogida con código corto de 4 cifras.
- Carta organizada en cuadros por categoría; al tocar uno se despliega la lista de productos.
- Modificadores simples, carrito y confirmación explícita del pedido.
- Ventana de 45 segundos para cancelar pedidos nuevos.
- Comandero de cocina con estados Nuevo / En preparación / Listo.
- Caja en la misma pantalla: registro de efectivo o tarjeta cobrada en el TPV externo, entradas y salidas de dinero y corte de caja con recuento y tique.
- Informes de ventas y de cortes de caja, con las mismas cifras en la web y en el ordenador del local. Ver [docs/CAJA.md](docs/CAJA.md).
- Llamada al equipo desde la carta del cliente.
- Edición Owner con disponibilidad de carta, inventario, caducidades y control de botellas.
- Captura asistida de facturas/etiquetas con OCR visual mediante Cloudflare Workers AI (VLM con extracción de texto estructurada).
- Captura de botellas con estimación visual del volumen restante, cálculo de raciones y confirmación manual antes de guardar.
- Descuento de inventario y ml de botella al cerrar el pedido, cuando el artículo de inventario está asociado a un producto de carta.
- Insights IA opcionales sobre caducidades, frescura, compras y ventas.
- División de cuenta en pagos iguales parciales, registrando cada abono y cerrando la cuenta al completar el total.
- PWA instalable y caché de recursos estáticos. Tras abrirla una vez con conexión, la interfaz puede volver a cargarse sin red; el API no se guarda en caché. Los pedidos y cambios offline se guardan en una cola local para sincronizarse al reconectar.
- Impresión ESC/POS con tildes, ñ y € (CP858/WPC1252): USB/serie directo desde Chrome/Edge (Web Serial) e impresoras de red mediante [Kouzina Print Bridge](bridge/README.md).
- Impresión automática de comandas de cocina desde un dispositivo designado.
- Apertura del cajón portamonedas (puerto DK de la impresora de Caja) al confirmar un cobro en efectivo.
- Worker API con Durable Object SQLite para estado persistente y difusión en tiempo real por WebSocket entre dispositivos.
- Los QR se generan mediante un servicio externo de imágenes QR; sustituirlo por generación local o un proveedor propio antes de una operación con requisitos estrictos de privacidad/disponibilidad.

- Compras y márgenes: margen y escandallo por plato (con rendimiento), PVP sugerido, ingeniería de menú, alertas de subida de precio, proveedores, pedidos por WhatsApp o correo (los envía el usuario), albaranes por foto (con o sin pedido), mermas y recuentos.
- IA con la clave del propio restaurante (Claude, OpenAI o Gemini) en Configuración › IA. Ver [docs/BACKOFFICE.md](docs/BACKOFFICE.md).
- Zina recomienda al dueño qué hacer (precios, carta, compras, caducidades, mermas, descuadres) a partir de sus datos.
- Zina, asistente por WhatsApp para el dueño (ventas, márgenes, stock, pedidos), con Workers AI o Muse. Ver [docs/ASISTENTE.md](docs/ASISTENTE.md).
- Tarjeta de fidelidad (Marketing): tarjeta de sellos anónima en el móvil, Apple Wallet y Google Wallet, sellado en caja con QR o código, y avisos push de ofertas. Ver [docs/FIDELIDAD.md](docs/FIDELIDAD.md).
- Reservas e inventario enlazados con el proyecto de Lovable: pestaña Reservas, avisos en las mesas del Salón y stock que baja con cada venta, también sin internet. Ver [docs/RESERVAS.md](docs/RESERVAS.md).
- Carta en vídeo: foto y vídeo por plato (Cloudflare R2), visor vertical tipo reels en la carta QR y generación opcional del vídeo con IA a partir de la foto (fal.ai · Kling).

## Un ejecutable por restaurante

`node fabrica` abre un panel para dar de alta un restaurante y sacar su programa para Windows, Mac o Linux, con su nombre, icono, carta y datos fiscales. Los clientes heredan de un tipo de negocio y de una base común. Ver [fabrica/README.md](fabrica/README.md).

## Fuera del MVP

Cobro online y facturación electrónica (VeriFactu en preparación). El OCR/VLM, inventario, cálculo de raciones, Insights IA y división sencilla de cuenta ya están incorporados en esta ampliación. El pago con tarjeta se registra aquí después de cobrarlo en el terminal habitual; este proyecto no procesa tarjetas.

## Prueba local de interfaz

Se puede abrir `public/index.html` directamente para revisar la interfaz. Para probar la API, la persistencia y los WebSockets hace falta ejecutar el proyecto en el entorno Cloudflare Workers.

## Publicar en Cloudflare

Requisitos: cuenta Cloudflare con Workers habilitado y Node.js instalado.

1. Desde la carpeta del proyecto, autentícate: `npx wrangler@latest login`.
2. Despliega: `npx wrangler@latest deploy`.
3. En Cloudflare Workers, habilita Workers AI para la cuenta. El proyecto declara el binding `AI` en `wrangler.jsonc`; comprueba que el binding esté disponible en el entorno antes de desplegar.
4. Cloudflare creará el Worker, servirá `public/` como assets, conectará Workers AI y provisionará el Durable Object SQLite declarado en `wrangler.jsonc`.
5. Abre la URL `*.workers.dev` que muestre Wrangler. Para otro restaurante, añade `?shop=slug-del-restaurante`.

Para desarrollo con emulación local: `npx wrangler@latest dev`.

## Primer uso

- Panel del equipo: abre la URL raíz.
- Cliente en mesa: `/?shop=el-rincon&pedido=1&mesa=B1`.
- Recogida: `/?shop=el-rincon&pedido=1&llevar=1`.
- Para cada mesa, usa `Ver QR de carta` en Salón y genera un enlace con la mesa preseleccionada.

## Carta en vídeo

1. No hay que crear nada a mano: `wrangler.jsonc` declara el binding R2 `MEDIA` sin nombre de bucket y Wrangler (4.45 o posterior, el `npx wrangler@latest` de abajo) lo crea y enlaza en el primer `deploy`, uno para producción y otro para staging. Si algún día se quiere un nombre fijo, añade `"bucket_name"` al binding.
2. Opcional, para generar vídeos con IA: crea una clave en fal.ai y guárdala como secreto:
   `npx wrangler secret put FAL_KEY` (y `--env staging`). Sin la clave, la subida de fotos y vídeos funciona igual y el botón de IA avisa de que no está configurado.
   - Modelo por defecto: `fal-ai/kling-video/v3/turbo/standard/image-to-video`. Se puede cambiar con la variable `FAL_VIDEO_MODEL` (cualquier modelo image-to-video de fal que acepte `prompt`, `image_url` y `duration`) y la duración con `FAL_VIDEO_SECONDS`.
   - Cupo: 10 vídeos IA por restaurante y día (`settings.aiVideoDailyLimit`).
3. En la vista Carta, pulsa **🎬 Foto y vídeo** en cada producto.

Recomendaciones de vídeo: vertical 9:16, 5–15 s, MP4 H.264. En iPhone, Ajustes › Cámara › Formatos › Más compatible (los .mov HEVC no se ven en muchos Android). El vídeo no se transcodifica; si se necesitan vídeos largos o calidades adaptativas, cambiar R2 por Cloudflare Stream.

## OCR/VLM e Insights IA

Documentación oficial: [Workers AI · Llama 3.2 11B Vision Instruct](https://developers.cloudflare.com/workers-ai/models/llama-3.2-11b-vision-instruct/) y [tutorial de configuración](https://developers.cloudflare.com/workers-ai/guides/tutorials/llama-vision-tutorial/).

- El endpoint `/api/ai/inventory` recibe imágenes JPEG/PNG/WebP de hasta 5 MB y usa `@cf/meta/llama-3.2-11b-vision-instruct` para leer texto de etiquetas/facturas y estimar el nivel de botella. La primera ejecución requiere aceptar la licencia de Meta para ese modelo en Workers AI (consulta la guía oficial enlazada abajo). El modelo devuelve campos estructurados; el usuario debe corregir y confirmar antes de guardar.
- `/api/ai/insights` cruza inventario, ventas y carta y devuelve recomendaciones no vinculantes.
- La precisión de volumen restante depende de una foto frontal, buena iluminación, botella vertical y etiqueta/forma visibles. La estimación visual no sustituye un pesaje o medición.
- Para descontar consumos, edita la referencia de inventario y asígnale el producto correspondiente de la carta. Para botellas, el volumen consumido por venta usa la ración estándar configurada.
- La división de cuenta de esta versión es por partes iguales (2–6 personas); los cobros se registran como abonos parciales y el inventario solo se consume al liquidar el pedido completo.

## Consideraciones antes de producción

Esta entrega es un MVP de validación, no un TPV fiscal listo para vender. La API no incorpora autenticación ni autorización y sus endpoints no deben exponerse con datos reales hasta añadir inicio de sesión, permisos de Owner/Team y protección contra abuso. Antes de operar con datos reales también se necesitan política de copias/retención, integración de pagos o TPV si se desea, pruebas con hardware del local y revisión profesional de Verifactu/facturación aplicable. El identificador `shop` separa los espacios de datos, pero por sí solo no es un mecanismo de seguridad.
