# Caja, cortes y ventas

La **caja** reúne lo cobrado desde el último corte. El **corte de caja** la cierra: compara el efectivo contado con el que debería haber, guarda el resultado con su número e imprime el tique. **Informes › Ventas** suma los cobros de cualquier periodo. La web y el ordenador del local dan las mismas cifras.

## Cada día

1. **Empezar.** En Cocina y caja, «Poner el fondo»: el efectivo que hay en el cajón para dar cambio. Solo hace falta la primera vez; después lo deja puesto cada corte.
2. **Durante el día.** «Entrada o salida» apunta el dinero que entra o sale del cajón sin ser un cobro. Una compra pagada en efectivo se apunta en Informes › Gastos y reposición y sale de la misma caja.
3. **Cerrar.** «Hacer corte de caja»: se escribe el efectivo contado (o se cuenta por billetes y monedas) y cuánto se queda para la caja siguiente. El total del datáfono es opcional y sirve para comprobar la tarjeta.

```
Debe haber en el cajón = fondo + cobros en efectivo + entradas − salidas − gastos pagados en efectivo
```

El corte sale por la impresora de Caja y ya no cambia. Los anteriores están en Informes › Cortes de caja: se pueden ver, volver a imprimir y descargar para Excel.

## Qué entra en cada corte

- Todo lo cobrado desde el corte anterior, sea la hora que sea. Cerrar a las 2 de la madrugada no parte la noche.
- Las cuentas abiertas no entran: se cobran en la caja siguiente. La pantalla dice cuántas quedan.
- Una cuenta dividida entra parte a parte, cada una en la caja en la que se cobró.
- Las invitaciones y los pedidos cancelados se cuentan aparte y no suman. Los que cancela el propio cliente desde su móvil llevan «por el cliente».
- Si se cobra algo mientras se cuenta, la pantalla avisa, y el servidor no acepta un corte hecho con la cifra antigua.
- Dos aparatos no pueden hacer el mismo corte: el segundo ve el que ya está hecho.

## Ventas

Por día, hora, forma de pago, origen (sala, carta QR o recogida), producto, categoría e IVA, con descuentos, invitaciones, pedidos cancelados y facturas emitidas. Al tocar un día se ven sus cobros uno a uno, y desde ahí se puede hacer la factura de un cobro de hace días.

- El día de trabajo va de 4:00 a 4:00, hora de Madrid.
- Cada periodo se compara con el equivalente anterior: un viernes con el viernes de antes, lo que va de mes con los mismos días del mes pasado, y hoy solo hasta la hora que es.
- «Descargar para Excel» saca un CSV con punto y coma y coma decimal.
- Zina, el asistente de WhatsApp y los márgenes usan estas mismas ventas.

## La web y el local

| | Ordenador del local | Web |
| --- | --- | --- |
| Cobrar, apuntar dinero y hacer el corte | Sí | No, solo se consulta |
| Ventas y cortes | Todos | Todos, copiados del local |

- El local sube cada cobro y cada corte en unos segundos. Sin internet lo guarda y lo sube al volver.
- Los dos lados comparan sus totales. La web dice «Cuadra con el ordenador del local» o cuántos cobros y euros faltan por llegar, y avisa si el local lleva más de 10 minutos sin dar señales.
- Para eso el ordenador del local tiene que estar enlazado con la web ([cómo se enlaza](../bridge/README.md#enlazar-con-la-nube)): arriba a la derecha pone «Servidor local · nube ✓». Sin enlazar, cada lado enseña solo sus cobros, y lo dice en Informes.
- Un restaurante sin Kouzina Local hace la caja y los cortes en la web.
- Las ventas y los cortes solo se copian si la web publicada es la 2.2 o posterior. Con una anterior, el local avisa y lo guarda todo; al publicarla sube lo que falte.

## Cobros sin conexión con el servidor

Si un móvil o una tablet pierde la conexión, el cobro se guarda en ese aparato, la caja lo avisa y se envía solo al volver. Conserva la hora a la que se hizo (hasta una semana) y entra en la caja que esté abierta al llegar, marcado como «sin conexión».

- Cada cobro lleva un identificador (`op`): repetir el envío no lo apunta dos veces, ni vuelve a imprimir ni a abrir el cajón.
- Si la cuenta ya se había cobrado desde otro aparato, no se apunta. El aparato que lo cobró lo enseña con su mesa, importe y hora para que alguien lo revise.
- En la copia de la web no se puede cobrar, tampoco sin conexión.

## Cómo se guarda

| Clave | Contenido |
| --- | --- |
| `ventas:<AAAA-MM-DD>` | Cobros y pedidos cancelados de un día de trabajo |
| `corte:<momento>:<número>` | Un corte entero: efectivo, tarjeta, ventas, movimientos y gastos |
| `libro` | Número de cobros, importe y revisión de cada día |
| `cortes` | Lista de cortes para el historial |

- El estado que reciben las pantallas (`state`) lleva la caja abierta y los cobros de los 3 últimos días.
- En la web, un cobro, su factura y su línea del libro se guardan de una vez. En el disco del local van seguidos, y al arrancar se completa la venta o el corte que un apagón dejara a medias.
- Al estrenar la 2.2, los cobros que ya había pasan al libro y los de hoy entran en la primera caja.
- Las cuentas están en `src/caja.js`, que ejecutan igual el local y la web. Se suma en céntimos y el IVA se calcula como en la factura.

## API

| Petición | Respuesta |
| --- | --- |
| `GET /api/caja` | Caja abierta, últimos 60 cortes y estado de la copia |
| `GET /api/caja/cortes?antes=<clave>` | Los 60 cortes anteriores |
| `GET /api/caja/corte?clave=<clave>` | Un corte entero |
| `GET /api/ventas?desde=&hasta=` | Informe de un periodo de hasta 400 días |
| `GET /api/ventas/cobros?dia=` | Cobros de un día |

Acciones de `/api/action`: `cash.float`, `cash.move`, `cash.move.void`, `cash.drawer` y `cash.close`. La copia usa `/api/hub/libro` con la clave del servidor del local: `POST` compara, `PUT` sube y `GET` baja el libro entero en el alta.

## Límites

- No hay usuarios ni permisos: quien entra en la app del equipo ve la caja y puede hacer un corte. «Hecho por» es un texto libre.
- Un corte no se deshace ni se corrige. Un error se compensa con una entrada o una salida en la caja siguiente.
- El datáfono no está conectado: Kouzina compara el total que se escribe.
- Los cobros anteriores a la 2.2 no guardaban si se pidieron en sala o por QR: salen como «Sin dato».

## Pruebas

`node test/caja.test.mjs` (cuentas, cortes y casos raros) y `node test/caja-copia.test.mjs` (copia a la web con cortes de internet, webs antiguas, impresora y cajón).
