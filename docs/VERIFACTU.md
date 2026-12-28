# Kouzina Hub y VERI*FACTU

Estado a 12/12/2026. No es asesoramiento fiscal: conviene revisarlo con un asesor antes de vender el TPV.

## Plazos

- **Fabricantes de software** (QuAI Labs, por Kouzina Hub): obligados desde el 29/07/2025. No se puede comercializar como sistema de facturación un software que no cumpla el RD 1007/2023. La sanción puede llegar a 150.000 € por ejercicio y tipo de sistema (art. 201 bis LGT).
- **Usuarios** (los restaurantes): el RDL 43/2026 (BOE de 25/11/2026) fija el **6/10/2028** para sociedades y autónomos. Está pendiente de convalidación en el Congreso; si no se convalida, vuelven el 1/1/2027 para sociedades y el 1/7/2027 para el resto.

## Qué hace ya Kouzina Hub (rama de este PR)

| Requisito | Estado |
|---|---|
| Factura simplificada (F2) numerada por serie y año, sin huecos | ✅ Se emite en el servidor (Durable Object), en la misma escritura atómica que el cobro |
| Datos obligatorios del tique (NIF, razón social, n.º, fecha, tipo de IVA, total, "IVA incluido") | ✅ |
| Desglose de base y cuota por tipo de IVA, cuadrado al céntimo | ✅ |
| Registro de alta con huella SHA-256 encadenada (formato del documento técnico de la AEAT) | ✅ Verificado contra el ejemplo de la AEAT y con pruebas |
| QR tributario (URL `ValidarQR`, pruebas o producción) y leyenda "VERI*FACTU" | ✅ Impreso en ESC/POS nativo |
| Inalterabilidad: el NIF no se puede cambiar y no se puede volver a pruebas tras producción | ✅ |
| Verificación de la integridad de la cadena y exportación del registro | ✅ `/api/verifactu/verify`, `/api/invoices` |
| **Remisión directa a la AEAT** (decisión del 12/12/2026: vía B) | ✅ Implementada (`src/aeat.js`): XML `RegFactuSistemaFacturacion`, TLS mutuo con certificado, control de flujo, reintentos y estado por factura. ⚠️ **Sin probar contra la AEAT**: falta el certificado y validar el XML contra los XSD oficiales |
| Subsanación de registros rechazados | ⏳ Siguiente fase (hoy quedan como "Rechazada" con su código de error) |
| Factura completa (F1) a petición del cliente, rectificativas (R5) y anulación | ⏳ Siguiente fase |
| Inicio de sesión y roles: hoy cualquiera con la URL puede llamar a la API | ❌ **Imprescindible antes de usarlo con datos reales** |
| Validación de precios en el servidor (hoy el total del pedido viene del navegador) | ❌ Imprescindible antes de producción |
| Cobros sin conexión: la factura se emite al sincronizar, no en el momento | ⚠️ Con la facturación activa, conviene bloquear los cobros sin conexión |

Se usa la **modalidad VERI*FACTU** (remisión inmediata). Así no hace falta firma XAdES de cada registro ni el registro de eventos que exige la modalidad "No VERI*FACTU".

## Remisión a la AEAT: dos vías

**A. Proveedor de API VERI*FACTU (recomendada para lanzar).** Kouzina envía cada factura a un proveedor, que la registra, la remite a la AEAT, gestiona reintentos y errores, y devuelve el estado. Ejemplo: BeeL cobra unos 19 €/mes por NIF con 250 facturas, tiene sandbox gratuito, y cada restaurante firma una sola vez la representación a favor del proveedor (art. 5 de la Orden HAC/1177/2024). Antes de elegir, hay que comparar 2–3 proveedores (BeeL, Verifacti, B2Brouter, Invopop, fiskaly…) en precio por NIF, volumen de tiques, SLA y si admiten facturas simplificadas en volumen.
- Ventajas: en producción en semanas, sin certificados ni SOAP, y el proveedor responde de su parte ante cambios de la AEAT.
- Inconvenientes: coste recurrente por local y dependencia de un tercero.
- Ojo: si Kouzina genera e imprime la factura con el QR, lo más prudente es que **QuAI Labs firme igualmente su propia declaración responsable** de Kouzina Hub.

**B. Envío directo propio.** El Worker envía el XML `RegFactuSistemaFacturacion` por SOAP con certificado electrónico (mTLS; Cloudflare admite certificados de cliente con `mtls_certificates`).
- Es necesario uno de estos dos caminos: el certificado de cada restaurante, o que QuAI Labs actúe como **colaborador social** o representante con su propio certificado.
- Hay que implementar el control de flujo de la AEAT (tiempo de espera entre envíos, lotes de hasta 1.000 registros), las respuestas parcialmente correctas, la subsanación y las incidencias.
- Ventajas: sin coste por factura y control total.
- Inconvenientes: 3–5 semanas más de desarrollo, mantenimiento normativo propio y gestión de certificados.

La cadena de huellas y la numeración que ya genera Kouzina sirven para las dos vías. Se puede empezar con A y migrar a B cuando haya volumen.

## Puesta en marcha del envío directo (vía B)

1. **Certificado del presentador.** Puede ser el de QuAI Labs (representante de persona jurídica, de la FNMT u otra CA cualificada) o un certificado de sello. Expórtalo en `.p12` y conviértelo a PEM:
   ```
   openssl pkcs12 -in certificado.p12 -clcerts -nokeys -out cert.pem
   openssl pkcs12 -in certificado.p12 -nocerts -nodes -out key.pem
   ```
2. **Súbelo a Cloudflare:** `npx wrangler mtls-certificate upload --cert cert.pem --key key.pem --name aeat-presentador`. Después borra `key.pem` del ordenador: la clave privada queda solo en Cloudflare y nunca va al repositorio.
3. **Configura `wrangler.jsonc`.** Las instrucciones están comentadas dentro del propio fichero.
   - Añade el binding `AEAT_CERT` con el id devuelto, en el entorno principal y también en `env.staging`.
   - Define `KOUZINA_PRODUCER_NIF` y `KOUZINA_PRODUCER_NAME` con los datos de QuAI Labs como productor.
   - Opcionalmente, `KOUZINA_INSTALLATION_ID`.
   - `AEAT_CERT_TYPE = "sello"` si es un certificado de sello.
   Después, despliega en staging.
4. **Pruebas en preproducción:**
   - En Facturación, activa la facturación en el entorno **Pruebas** con un NIF de pruebas.
   - Cobra unos tiques y comprueba que pasan a "Aceptada por la AEAT" con su CSV.
   - Fuerza errores (NIF mal formado, importes) para ver las respuestas "Rechazada".
5. **Valida el XML contra los XSD oficiales** (`SuministroLR.xsd`, `SuministroInformacion.xsd`). No se pudieron descargar desde el entorno de desarrollo. Es lo primero que hay que revisar si la AEAT devuelve un error de esquema (`env:Client`).
6. **Riesgo técnico a vigilar:** que Cloudflare Workers acepte la cadena del certificado del servidor de la AEAT. Si fallara, la alternativa es enviar desde el Kouzina Print Bridge, el servicio que ya se instala en el local.

**Funcionamiento**
- Cada cobro facturado entra en una cola del Durable Object y una alarma la envía.
- Se respeta el control de flujo de la AEAT: espera `TiempoEsperaEnvio` (60 s al inicio) entre envíos, o envía antes si se acumulan 1.000 registros.
- Errores de red o `env:Server`: reintenta con espera creciente, hasta un máximo de 15 min.
- `env:Client` (mensaje mal formado): la cola se pone en pausa, sin bucles, hasta que alguien pulse "Enviar ahora".
- Sin certificado o sin datos del emisor: las facturas esperan en la cola y se vuelve a mirar cada 10 minutos. Al completar los datos se envían.
- Cada factura guarda su estado, el código de error y el CSV.

## Pasos formales

1. **Declaración responsable de Kouzina Hub** (art. 13 RD 1007/2023 y art. 15 Orden HAC/1177/2024). No hay homologación de Hacienda: la firma el productor, QuAI Labs, y debe ir incluida en el propio sistema y ser accesible desde él, para cada versión. Contenido mínimo:
   - nombre del sistema (Kouzina Hub), código identificador (`KH`) y versión;
   - componentes y funcionalidades;
   - que funciona exclusivamente en modalidad VERI*FACTU;
   - razón social, NIF y dirección del productor;
   - declaración de que cumple el art. 29.2.j LGT, el RD 1007/2023 y la Orden HAC/1177/2024;
   - fecha y lugar de firma.
   → Siguiente paso: redactarla con el asesor y añadirla a la app (pantalla Facturación → "Declaración responsable").
2. **Certificado electrónico de QuAI Labs** (FNMT de representante de persona jurídica) para el portal de pruebas de la AEAT y, en la vía B, para la remisión.
3. **Pruebas en el entorno de preproducción de la AEAT** (`prewww1.aeat.es` / `prewww2.aeat.es`). Kouzina ya imprime el QR de pruebas con la marca "ENTORNO DE PRUEBAS".
4. **Representación de cada restaurante.** Con la vía B, QuAI Labs presenta en nombre de cada restaurante, y hay dos formas de hacerlo:
   - Cada restaurante otorga a QuAI Labs un **apoderamiento** para este trámite en el registro de apoderamientos de la AEAT. Es lo más rápido con pocos locales.
   - QuAI Labs firma con la AEAT un **acuerdo de colaboración social** para presentar por sus clientes. Conviene si el número de locales crece.
5. **Contrato y textos legales con el cliente:** condiciones del servicio, encargo de tratamiento (RGPD) y conservación de las facturas durante 4 años (el registro exportable ya existe).
6. **Paso a producción por local:**
   - datos fiscales revisados;
   - IVA por producto (10 % en hostelería, salvo excepciones);
   - cambiar el entorno a "Producción", que es irreversible;
   - imprimir un tique de prueba y comprobar el QR en la sede de la AEAT.

## Fuentes

- RDL 43/2026: [Cuatrecasas](https://www.cuatrecasas.com/es/latam/fiscalidad/art/rdl-43-2026-veri-factu)
- [Calendario actualizado (Properly)](https://www.properly.es/blog/calendario-verifactu-actualizado/)
- [FAQ huella de la AEAT](https://sede.agenciatributaria.gob.es/Sede/iva/sistemas-informaticos-facturacion-verifactu/preguntas-frecuentes/huella-hash.html)
- QR: [verifactu-sdk](https://eloi24.github.io/verifactu-sdk/guide/qr-code)
- Proveedores: [comparativa de BeeL, que es parte interesada](https://beel.es/blog/comparativa-apis-verifactu)

## Modalidad sin remisión (no VERI*FACTU)

Se elige en Configuración → Facturación → Modalidad.

- No se envía nada a la AEAT. El tique lleva el QR (`ValidarQRNoVerifactu`) pero no la leyenda «Factura verificable / VERI*FACTU».
- Cada registro de alta se firma en el servidor del local con el certificado del restaurante (XAdES-EPES enveloped, política AGE `urn:oid:2.16.724.1.3.1.1.2.1.9`, RSA-SHA256, C14N 1.0). Ver `bridge/xades.mjs`; el lector de `.pfx` admite AES (PBES2), 3DES y RC2.
- Registro de eventos encadenado y firmado (`src/sif.js`): 01 al empezar, 02 al volver a VERI*FACTU, 03/05 (y 04/06 si hay anomalías) y resumen 10 cada 6 horas de funcionamiento, 08/09 al exportar.
- Exportación: `/api/sif/export?type=registros|eventos`.
- Regla del año natural: si en el año ya hay facturas en VERI*FACTU, no se puede pasar a sin remisión hasta el 1 de enero.
- `TipoUsoPosibleSoloVerifactu` pasa a `N`: la declaración responsable debe indicar que el sistema admite las dos modalidades.
- Pendiente: validar el XML de eventos contra `EventosSIF.xsd` oficial (sin `DatosPropiosEvento`; el resumen va en `OtrosDatosEvento`).
