# Reservas e inventario (proyecto de Lovable)

Kouzina usa las reservas y el inventario de `quailabs/reserva-f-cil-ai`. Ese proyecto es de un solo restaurante, así que cada cliente necesita el suyo.

## Conectar un local

1. En la app de Lovable, crea una cuenta para Kouzina desde la pantalla de acceso (por ejemplo, con un correo solo para el TPV).
2. En **Equipo**, dale el rol **Administrador**. Con el rol Personal funcionan las ventas y las reservas, pero Lovable no acepta compras, mermas ni recuentos.
3. En Kouzina: Owner › **Configuración › Reservas e inventario**. Pega el `.env` del proyecto en el primer campo (rellena la dirección y la clave pública) y escribe el correo y la contraseña de esa cuenta.
4. Revisa lo que no se haya vinculado solo y pulsa «Crear en Lovable» o elígelo en la lista.
5. Opcional: la dirección de la app publicada de Lovable, para que el cliente reciba el correo de confirmación y el recordatorio cuando confirmas desde Kouzina. Necesita la ruta `/api/public/kouzina/reservation` en ese proyecto.

Si el local usa Kouzina Local, se conecta en el servidor del local. La nube no se conecta por su cuenta.

## Quién manda en cada cosa

| Lovable | Kouzina |
| --- | --- |
| Reservas, lista de espera y mesas reservables | Carta y precios |
| Existencias, costes, mínimos y recetas | Pedidos, cobros y facturas |

- Una venta cobrada se registra en Lovable como comanda pagada con `source = 'kouzina'`. `validate_order` descuenta el stock y la venta cuenta para la previsión de consumo.
- Un plato sin vincular se cobra igual, pero no descuenta stock en Lovable.
- Se descargan datos cada 5 minutos y al abrir la pestaña. Los cambios de Kouzina se envían al momento.

## Sin internet

Cada operación se guarda en disco a la vez que el cobro y se envía en orden al volver la conexión. Todas se pueden repetir sin duplicar. Si Lovable rechaza una (por ejemplo, la mesa se reservó allí mientras tanto), aparece como incidencia para reintentarla o descartarla.

## Seguridad

- La contraseña se guarda en el almacenamiento del local, nunca en el estado que reciben las tablets o la carta QR, ni en los ejecutables.
- Los datos personales de las reservas tampoco entran en ese estado y no se guardan en los navegadores.
- En una nube sin contraseña de acceso hace falta un PIN de al menos 6 cifras. Tras 10 fallos se bloquea 15 minutos.

## Ejecutables por cliente

El perfil del cliente puede llevar la dirección y la clave publicable de Supabase en las opciones del módulo `reservas` (ver [fabrica/README.md](../fabrica/README.md)): salen ya rellenadas en la pantalla de conexión. Con el módulo `reservas` apagado no aparecen ni la pestaña ni la configuración.

## Límites

- Los pedidos a proveedores de Lovable no se copian a Kouzina.
- Kouzina admite 300 ingredientes.
- Solo se copian reservas desde ayer hasta 90 días vista.

## Pruebas

`node test/lovable-link.test.mjs` usa un Supabase simulado.
