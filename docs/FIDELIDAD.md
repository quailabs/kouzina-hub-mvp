# Tarjeta de fidelidad en Wallet

La tarjeta de los 10 sellos («10 cafés») en el móvil del cliente, sin app propia y sin tarjetas de papel.

## Cómo funciona

1. **Alta anónima.** El cliente escanea el QR del local (Owner › Marketing › «QR para que se apunten»), que abre la página pública `https://<worker>/tarjeta?shop=<local>`. No pide usuario ni contraseña, tampoco en staging: solo quedan abiertos la página, el alta, la tarjeta de cada cliente (con su token), el pase, el servicio web de Apple y las imágenes. Sellar, canjear, la lista de clientes y los avisos siguen protegidos, acepta las condiciones y ya tiene su tarjeta. No se pide nombre, teléfono ni email: la tarjeta es «Cliente K7M2» y lleva un código (`K7M2Q9XA`) y un QR.
2. **La tarjeta** se ve en el navegador (tarjeta larga, logo del local de fondo atenuado y los sellos delante, cada uno con su fecha y hora) y se puede añadir a **Apple Wallet** o **Google Wallet** con un botón.
3. **Sellar en caja.** Cocina y caja › «⭐ Fidelidad»: se escanea el QR con la cámara (Chrome/Edge en Android y escritorio) o se escribe el código, y se pulsa «+1 sello». Al llegar a 10 la tarjeta pasa a «premio» y se canjea con «🎁 Canjear premio». Opcionalmente, un PIN del equipo protege sellar, canjear, la lista de clientes y los avisos.
4. **Avisos (push).** Owner › Marketing › «Avisos a los clientes». El mensaje:
   - **Apple Wallet:** se escribe en el reverso del pase (campo «Novedades» con `changeMessage`) y se manda un empuje APNs vacío a cada iPhone registrado. El iPhone descarga el pase nuevo y muestra el texto como notificación con el icono del local. También avisa solo al ganar un sello («¡Nuevo sello! Llevas 4 / 10») o el premio.
   - **Google Wallet:** `addMessage` en la clase del local con `TEXT_AND_NOTIFY`.
   - Límite: **3 avisos al día** (Google no permite más de 3 avisos por pase en 24 h). El cliente puede apagarlos desde la cartera del móvil.

Datos: en el servidor solo se guardan el código, los sellos con su fecha y hora, los premios y los identificadores de los dispositivos que da Wallet para avisar. Nada de eso va en el estado que ven las pantallas del local.

## Configuración (una vez, para QuAI Labs, sirve para todos los locales)

No hace falta publicar nada en App Store ni Play Store, pero sí estas dos cuentas:

### Apple Wallet

1. Cuenta de **Apple Developer Program** (de pago, anual).
2. Certificates, Identifiers & Profiles › Identifiers › **Pass Type IDs** › `pass.tech.quailabs.kouzina` (ejemplo).
3. En ese Pass Type ID, «Create Certificate» con un CSR (`openssl req -new -newkey rsa:2048 -nodes -keyout pass.key -out pass.csr -subj "/CN=Kouzina Pass"`). Descarga `pass.cer`.
4. Convierte a PEM:
   ```
   openssl x509 -inform der -in pass.cer -out pass.pem
   openssl pkcs8 -topk8 -nocrypt -in pass.key -out pass.p8.pem
   ```
   Si lo exportaste como `.p12` desde el Llavero: `openssl pkcs12 -in pass.p12 -clcerts -nokeys -out pass.pem` y `openssl pkcs12 -in pass.p12 -nocerts -nodes | openssl pkcs8 -topk8 -nocrypt -out pass.p8.pem`.
5. Descarga el intermedio **Apple WWDR G4** de apple.com/certificateauthority y conviértelo: `openssl x509 -inform der -in AppleWWDRCAG4.cer -out wwdr.pem`.
6. Secretos y variables del Worker (repite con `--env staging`):
   ```
   npx wrangler secret put APPLE_PASS_CERT  < pass.pem
   npx wrangler secret put APPLE_PASS_KEY   < pass.p8.pem
   npx wrangler secret put APPLE_WWDR_CERT  < wwdr.pem
   npx wrangler secret put APPLE_PASS_TYPE_ID   # pass.tech.quailabs.kouzina
   npx wrangler secret put APPLE_TEAM_ID        # el Team ID de 10 caracteres
   ```
7. Avisos (APNs con el certificado del pase):
   ```
   npx wrangler mtls-certificate upload --cert pass.pem --key pass.p8.pem --name kouzina-pass-apns
   ```
   y descomenta en `wrangler.jsonc` el binding `APNS_CERT` con el id que devuelve.

Apple exige HTTPS para `webServiceURL`; el Worker en `*.workers.dev` o un dominio propio ya lo cumple. Si el local usa un dominio propio, pon `PUBLIC_ORIGIN` (por ejemplo `https://club.losportales.es`) en `vars`.

### Google Wallet

1. **Google Pay & Wallet Console** › Google Wallet API › crea la cuenta de emisor y apunta el **Issuer ID**.
2. En Google Cloud: activa la **Google Wallet API**, crea una **cuenta de servicio** y descarga su clave JSON.
3. En la consola de Wallet › Users, añade el email de la cuenta de servicio como Developer.
4. `npx wrangler secret put GOOGLE_WALLET_ISSUER_ID` y `npx wrangler secret put GOOGLE_WALLET_SERVICE_ACCOUNT < clave.json`.
5. Mientras la cuenta está en modo demo, solo los usuarios de prueba pueden guardar la tarjeta. Para todos, pide **publishing access** en la consola.

Sin estas cuentas la tarjeta funciona igual en el navegador (el cliente puede añadirla a su pantalla de inicio), pero sin botones de Wallet ni avisos push.

## Estado

- Probado en `test/loyalty.test.mjs`: sellos con fecha y hora, ZIP del `.pkpass`, SHA-1 del manifest, **firma PKCS#7 verificada con openssl**, servicio web de Apple (alta, baja, lista de pases cambiados, descarga del pase), empuje APNs, avisos y límite diario, JWT de Google verificado con la clave pública y actualización del objeto.
- **Sin probar con cuentas reales** de Apple y Google (faltan los certificados). Lo primero a comprobar con el certificado real: que el iPhone acepta el pase y que el empuje APNs sale desde el Worker (APNs solo habla HTTP/2; si Cloudflare no lo negocia con el certificado mTLS, el empuje se moverá a Kouzina Local, que es Node).
