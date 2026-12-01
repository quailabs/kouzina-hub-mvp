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
