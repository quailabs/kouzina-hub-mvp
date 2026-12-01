# Kouzina Hub MVP

MVP PWA para restaurantes: QR Ordering, gestión de sala, comandero, recogida, inventario y pagos parciales.

## Estructura
- `public/`: interfaz PWA, recursos estáticos y service worker.
- `src/worker.js`: API y Durable Object para estado compartido.
- `wrangler.jsonc`: configuración de Cloudflare Workers, Assets, Workers AI y Durable Objects.
- `CHANGELOG.md`: módulos adicionales incorporados.

## Desarrollo y despliegue
Requiere Node.js y cuenta Cloudflare con Workers. Ejecuta `npx wrangler@latest login`, después `npx wrangler@latest dev` para probar y `npx wrangler@latest deploy` para desplegar.

Activa Workers AI y revisa el binding `AI` antes de utilizar OCR/VLM e Insights.

## Importante
Esta es una entrega MVP de validación. No procesa pagos con tarjeta ni sustituye un TPV fiscal. Antes de operar con datos reales, añade autenticación y autorización para Owner/Team, protección de API, copias y retención, y revisión de obligaciones fiscales aplicables. La estimación visual de botellas debe validarse manualmente.
