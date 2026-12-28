# Repaso con la carta real de Los Portales
- **La Carta se abre con sus productos a la vista.** Antes salía vacía la primera vez en cada aparato, hasta tocar una categoría.
- **La pantalla ya no se repinta sin parar** cuando hay facturas VERI*FACTU en cola y falta el certificado. Pasaba desde la 2.1 y los botones dejaban de responder.
- **Carta de Los Portales**: sus 28 productos, con extras y alérgenos, en lugar de la carta de muestra. Al instalar encima se cambian los platos de muestra que nadie tocó, y se conserva lo añadido, los cobros y las mesas.
- **Carta más cómoda**: precios con coma o con punto, alérgenos del producto, y categorías que se renombran, cambian de icono y se borran. Lo que se está escribiendo ya no se pierde si llega un pedido.
- **Aviso de impresora**: si una comanda, un tique, una factura o un corte no salen, lo dice en todos los aparatos del equipo, con «Volver a imprimir».
- **El cliente puede cancelar su pedido** desde el móvil en los primeros 45 segundos. Cocina recibe un tique de anulado.
- **Códigos QR sin servicios de fuera**: salen sin internet, y los datos de las facturas y de las tarjetas no pasan por terceros. Sin la web enlazada, el QR de mesa lleva la dirección del ordenador en el wifi del local (antes llevaba 127.0.0.1, que ningún móvil puede abrir). «Imprimir QR» saca solo la ficha.
- Sin conexión, los móviles también lo avisan. Los toques repetidos ya no duplican, y la pantalla de cobro se actualiza si otro aparato cobra.
- Si una operación falla a medias, el servidor la deshace entera.
- Kouzina Local pasa a la 2.3.0.

# Corte de caja diario e informes de ventas
- **Corte de caja** en Cocina y caja: fondo inicial, entradas y salidas, efectivo contado (también por billetes y monedas), descuadre, total del datáfono y tique impreso. Va de un corte al siguiente, así que cerrar de madrugada no parte la noche. Los cortes van numerados y ya no cambian.
- **Informes › Ventas**: por día, hora, forma de pago, origen (sala, carta QR o recogida), producto, categoría e IVA, comparado con el periodo equivalente. **Informes › Cortes de caja** guarda el historial. Las dos se descargan para Excel.
- **La web y el local dan las mismas cifras.** El local sube cada cobro y cada corte, los dos lados comparan sus totales y la web dice cuánto falta por llegar si el local se queda sin internet.
- **Cobros sin conexión**: un móvil o una tablet que pierde la conexión guarda el cobro, lo avisa y lo envía solo al volver. Cada cobro se apunta una vez aunque se repita el envío, y si la cuenta ya se cobró desde otro aparato queda señalado para revisarlo.
- **Cuentas divididas**: al cobrar la segunda parte se sigue dividiendo entre las mismas personas. Antes volvía a dos y cobraba todo lo que quedaba.
- «Cobrado hoy», Zina, los márgenes y el asistente usan estas mismas ventas. El día de trabajo va de 4:00 a 4:00.
- Los datos del servidor del local llegan al disco antes de sustituir a los anteriores, para que un corte de luz no los deje a medias.
- Kouzina Local pasa a la 2.2.0. Para que la web guarde ventas y cortes hay que publicarla con esta versión. Ver docs/CAJA.md.

# Los Portales sin restos de El Rincón
- En un ordenador que ya tenía Kouzina, el ejecutable del cliente cambia la carta, las mesas y el inventario de la demostración por los suyos si nadie los ha tocado. Los cobros y las facturas se conservan, y con una cuenta abierta las mesas esperan.
- Si en ese ordenador no se ha facturado todavía, toma también la modalidad de facturación del cliente.
- La demostración sin estrenar ya no se ofrece como datos por recuperar.

# Fábrica de ejecutables por cliente
- **`node fabrica`** abre un panel para dar de alta clientes y sacar su ejecutable de Windows, Mac o Linux con su nombre, icono, color, logo del tique, mesas, carta y datos fiscales. También funciona desde la terminal, y GitHub Actions prueba la instalación en cada sistema. Guía en fabrica/README.md.
- **Herencia**: base común, tipo de negocio (restaurante, bar, cafetería, para llevar) y cliente. Cada nivel solo dice lo que cambia, y se ve de dónde sale cada dato. Un segundo local puede heredar de otro cliente.
- **Los Portales** es el primer cliente: su ventana, su app, sus enlaces y sus tiques salen con su nombre en lugar de «el-rincon». Si el ordenador ya trabajaba como «el-rincon» con sus datos, los trae.
- **Mac y Linux** ya no necesitan instalar Node.js: tienen su propio ejecutable.
- **Módulos por tipo o por cliente**: se pueden apagar pestañas, y las reservas de Lovable salen con su conexión puesta.
- **Clave de nube por local**: cada ejecutable lleva una clave que solo abre su local. La maestra (`KOUZINA_HUB_SECRET`) sigue valiendo para los locales ya instalados.
- El repositorio es público: los datos fiscales y las claves van en `fabrica/privado/`, que git ignora.
- El logo del tique ya no se deforma al imprimirlo.

# Reservas e inventario enlazados con Lovable
- **Configuración › Reservas e inventario**: conecta el local con su proyecto de Lovable (reserva-f-cil-ai) con una cuenta del equipo. Los platos, ingredientes y mesas que se llaman igual se vinculan solos; los que faltan se crean allí con un botón.
- **Pestaña Reservas**: confirmar, rechazar, asignar mesa, sentar, «no ha venido», editar y crear, con aviso de horario, aforo y choques de mesa. Lista de espera a la vista.
- **Salón**: la próxima reserva de hoy en cada mesa y, dentro de la mesa, las alergias y notas. Al cobrar una mesa sentada con reserva, la reserva queda completada.
- **Stock único**: cada venta descuenta los ingredientes en Lovable según su receta. Existencias, costes, mínimos y recetas se copian aquí; compras, mermas y recuentos de Kouzina se envían allí.
- **Sin internet** se sigue trabajando: los cambios quedan en una cola guardada en disco y se envían en orden, sin duplicar.
- Los descuentos y cortesías ya no alteran los ingredientes que se descuentan. La alarma compartida solo envía a la AEAT cuando le toca. Ver docs/RESERVAS.md.

# Back-office tipo haddock: albaranes, inventario, escandallos, pedidos y Zina
- **IA con la clave del restaurante**: Configuración › IA permite poner una clave de Claude (Anthropic), OpenAI o Gemini y elegir el modelo. Se prueba al guardar, se guarda fuera del estado (nunca llega a tablets ni a la carta) y la usan la lectura de albaranes, etiquetas y botellas, Insights y el análisis de Zina. Sin clave se sigue usando Workers AI.
- **Albaranes sin pedido**: foto → la IA transcribe proveedor, número, fecha y líneas → se asigna cada línea a un producto (o se crea uno nuevo) → suma existencias, actualiza costes (con conversión g/kg, ml/l) y avisa de subidas. Histórico de albaranes y compras del mes por proveedor. Las recepciones de pedidos también quedan en el histórico.
- **Inventario**: valor del stock, mermas con motivo y coste, recuentos con la diferencia frente al stock teórico en euros, stock mínimo, proveedor y rendimiento (%) por producto.
- **Escandallos**: el coste de cada ingrediente tiene en cuenta el rendimiento y las unidades (g, kg, ml, cl, l, botellas por ml). Detalle del escandallo por plato, PVP sugerido para el food cost objetivo, y **cada venta descuenta del stock los ingredientes de su receta**.
- **Ingeniería de menú** (30 días): estrella, caballo de batalla, puzzle y perro según lo que se vende y lo que deja.
- **Pedidos**: mensaje con el nombre del contacto y del local y la fecha de entrega en palabras; botones WhatsApp (también sin número guardado) y Correo con asunto; el usuario lo envía desde su móvil. Proveedores con contacto, días de pedido y pedido mínimo; «Repetir» un pedido anterior.
- **Zina** (antes «el asistente»): recomendaciones al dueño con datos reales, ordenadas por prioridad e impacto en euros (food cost alto y PVP sugerido, qué promocionar o quitar de la carta, subidas de precio, qué pedir hoy y pedido mínimo, pedidos sin recibir, caducidades, exceso de stock, mermas, descuadres de recuento, tendencia de ventas y compras frente a ventas). Panel en Compras y márgenes, «Pedir análisis a Zina» con la IA configurada y herramienta `recomendaciones` en WhatsApp.

# Tarjeta de fidelidad: enlace público
- Nueva página `/tarjeta?shop=<local>` para los clientes, sin login del equipo ni contraseña de staging. El QR de Marketing apunta a ella.
- En staging quedan fuera de la contraseña solo las rutas del cliente (`/api/loyalty/public|join|card|pkpass|google`), `/wallet/` y `/media/`. Sellar, canjear, clientes y avisos siguen protegidos.
- Marketing › Conexión con Wallet muestra el enlace público y qué falta para conectar Apple y Google Wallet.

# Tarjeta de fidelidad en Wallet (Marketing)
- Nueva pestaña Owner **Marketing**: programa de sellos (sellos para el premio, premio, colores, condiciones, PIN del equipo), diseño a partir del logo del local, QR para que los clientes se apunten, avisos a todos y lista de clientes.
- Alta **anónima** desde el QR (`?fidelidad=1`): «Cliente K7M2», sin nombre, teléfono ni email. Tarjeta larga con el logo de fondo atenuado y los sellos delante, cada uno con su fecha y hora.
- **Apple Wallet**: `.pkpass` (storeCard) generado y firmado en el Worker (PKCS#7 con WebCrypto, sin dependencias) y servicio web de actualización `/wallet/<local>/v1/…`. Empuje APNs con el certificado del pase (binding mTLS `APNS_CERT`).
- **Google Wallet**: botón con JWT firmado, LoyaltyClass/LoyaltyObject y avisos con `addMessage` `TEXT_AND_NOTIFY`.
- Cocina y caja › «⭐ Fidelidad»: sellar (+1/+2/+3) y canjear con el QR (cámara) o el código.
- Máximo 3 avisos al día. Configuración en docs/FIDELIDAD.md.

# Compras y márgenes (funciones tipo haddock)
- Nueva pestaña Owner **Compras y márgenes**: margen y food cost por plato (receta × último coste, sobre el precio sin IVA) con objetivo configurable.
- Alertas de subida de precio (≥ 3 %) al editar un coste o al recibir un albarán, con los platos afectados.
- Proveedores con WhatsApp y email; pedidos sugeridos por stock mínimo, consumo y plazo de entrega; pedidos en borrador y envío por WhatsApp (`wa.me`) o email.
- Recepción con foto del albarán: Workers AI lee las líneas (también notas a mano), se comparan con el pedido (faltas, sobras, precio distinto del pactado, productos de más), se suman existencias, se actualizan costes y se genera el texto de reclamación.
- Asistente por WhatsApp (Cloud API de Meta) con herramientas sobre los datos del restaurante y confirmación «SÍ» para las acciones. Workers AI por defecto, Muse Spark opcional. Ver docs/ASISTENTE.md.

# Carta en vídeo
- Foto y vídeo por producto, guardados en Cloudflare R2 (binding `MEDIA`, que Wrangler crea solo en el primer deploy) y servidos desde `/media/…` con soporte de Range (necesario para reproducir vídeo en Safari/iPhone).
- Vista Carta (Owner/Team): botón "🎬 Foto y vídeo" por producto para subir foto (se reduce y convierte a JPG en el móvil) o vídeo (MP4/WebM/MOV, hasta 80 MB), cambiarlos o quitarlos.
- "✨ Generar vídeo con IA desde la foto": clip de 5 s con Kling (fal.ai) a partir de la foto del plato. El trabajo queda guardado en el estado del restaurante y el vídeo se descarga a R2 al terminar. Cupo diario configurable (10 por defecto) para no disparar el gasto.
- Carta del cliente: foto del plato en cada tarjeta y botón "Carta en vídeo", un visor vertical a pantalla completa (tipo reels) que reproduce el plato visible, con precio, alérgenos y botón "Añadir +" o "Elegir opciones" para los menús por tiempos.

# Modo sin internet: Kouzina Local
- El ordenador del local pasa a ser el servidor del local (`bridge/kouzina-local.mjs`): ejecuta la misma lógica del TPV que la nube con almacenamiento en disco, sirve la app a las tablets por la red local y envía el tiempo real por WebSocket.
- Comandas de cocina, facturas y cajón los imprime el propio servidor por la red local, sin internet y sin pantallas abiertas. Sin duplicados, también tras reiniciar.
- Sincronización con la nube al haber internet: alta inicial (se trae carta, pedidos y cadena de facturas), buzón de pedidos QR y copia del estado. En la nube de un local con servidor, cobrar y facturar queda bloqueado (409) y la remisión a la AEAT la hace el local.
- La app detecta el servidor del local: impresoras compartidas por todas las tablets, panel de estado (nube, AEAT, tablets) y configuración de la nube y el certificado solo desde el propio ordenador.
- Nuevo `public/escpos.js` compartido entre navegador y servidor. Instalador de Windows actualizado (puerto 9101 en el firewall, arranque automático).

# Hardware de sala (impresoras y cajón)
- Cajón portamonedas: pulso ESC p por el puerto DK de la impresora de Caja tras cada cobro en efectivo confirmado (total, por mesa o parcial). Botón de prueba en Hardware.
- Tildes, ñ, ¿¡ y € en los tiques: páginas de códigos CP858 (por defecto) y WPC1252, con modo "sin tildes" de respaldo. Ancho 58/80 mm y baudios configurables.
- Impresión automática de comandas de cocina desde un dispositivo designado (pedidos QR al entrar, pedidos del equipo al enviarlos a cocina), sin duplicados.
- Kouzina Print Bridge (`bridge/`): servicio local Node sin dependencias para impresoras de red (RAW 9100) con código de vinculación, solo IP privadas, cola y reintentos.
- La cuenta impresa indica "Cuenta provisional · no válida como factura".

# Kouzina Hub MVP — actualización de módulos

## Extensiones incorporadas
- Captura OCR/VLM de facturas, etiquetas y botellas mediante Cloudflare Workers AI (`@cf/meta/llama-3.2-11b-vision-instruct`).
- Revisión humana obligatoria de los campos visuales antes de guardar.
- Inventario de alimentos/bebidas con caducidad, fecha de apertura y consumo recomendado calculado por frescura tras apertura.
- Control de botellas por volumen total, ml restantes y ración estándar; estimación de copas disponibles.
- Asociación de referencias de inventario con productos de carta para descontar existencias/raciones al liquidar un pedido.
- Insights IA sobre caducidades, frescura, existencias y ventas; son recomendaciones, no automatizaciones.
- División de cuentas en partes iguales de 2 a 6 comensales con pagos parciales y cierre al completar el saldo.

## Requisitos para activar IA
- Workers AI habilitado en la cuenta Cloudflare.
- Binding `AI` declarado en `wrangler.jsonc`.
- Aceptar la licencia y política de uso de Meta para el modelo Llama 3.2 Vision en la primera ejecución.

## Validaciones locales realizadas
- Flujo cliente QR: categorías, carrito, confirmación, recogida y cancelación.
- Flujo Owner: navegación a inventario y alta manual de botella.
- División de cuenta: cálculo de parte igual y registro del primer pago parcial.
- Worker: pagos parciales sin consumo prematuro y descuento de ml al liquidar la cuenta.

No se ha ejecutado un despliegue real ni se ha validado la inferencia contra una cuenta Workers AI autenticada.
