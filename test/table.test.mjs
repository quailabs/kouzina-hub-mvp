// Mesa que se guarda sola: añadir y quitar productos al momento, cancelar la
// mesa entera y cobrarla cuando se quiera, con su historial del día.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDiskStorage } from '../bridge/kouzina-local.mjs';
import { RestaurantRoom } from '../src/worker.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kz-table-'));
const room = new RestaurantRoom({ id: { toString: () => 'mesa' }, storage: createDiskStorage(tmp), blockConcurrencyWhile: fn => fn(), getWebSockets: () => [], acceptWebSocket() {} }, {});
await room.ready;
const act = async action => {
  const res = await room.fetch(new Request('https://x/api/action?shop=test', { method: 'POST', body: JSON.stringify(action) }));
  return { status: res.status, body: await res.json() };
};
const tableOrders = (state, t) => state.orders.filter(o => o.tableId === t);
const tostada = { itemId: 'tostada', name: 'Tostada con tomate', qty: 1, modifiers: [], courses: [], lineTotal: 2.2 };
const ensalada = { itemId: 'ensalada', name: 'Ensalada de la casa', qty: 1, modifiers: [], courses: [], lineTotal: 7 };

// Por defecto toda la carta es de pago inmediato: va a una comanda "lista".
let r = await act({ type: 'table.item.add', tableId: 'B1', orderId: 'o-1', item: tostada });
assert.equal(r.status, 200);
r = await act({ type: 'table.item.add', tableId: 'B1', orderId: 'o-2', item: tostada });
let orders = tableOrders(r.body.state, 'B1');
assert.equal(orders.length, 1, 'el mismo producto se suma a la misma línea');
assert.equal(orders[0].items[0].qty, 2);
assert.equal(orders[0].total, 4.4);
assert.equal(orders[0].status, 'ready');

// Sin pago inmediato: va a una comanda nueva que se envía a cocina después.
room.state.settings.instantPaymentAll = false;
r = await act({ type: 'table.item.add', tableId: 'B1', orderId: 'o-3', item: ensalada });
orders = tableOrders(r.body.state, 'B1');
const kitchen = orders.find(o => !o.instant);
assert.ok(kitchen && kitchen.status === 'new');

// Quitar: baja una unidad; al quedar vacía, la comanda desaparece.
const instant = orders.find(o => o.instant);
r = await act({ type: 'table.item.remove', orderId: instant.id, index: 0 });
assert.equal(tableOrders(r.body.state, 'B1').find(o => o.id === instant.id).total, 2.2);
r = await act({ type: 'table.item.remove', orderId: instant.id, index: 0 });
assert.ok(!tableOrders(r.body.state, 'B1').some(o => o.id === instant.id));

// Dos dispositivos a la vez: si la línea cambió de sitio, «−» quita la que se pulsó.
r = await act({ type: 'table.item.add', tableId: 'B3', orderId: 'k-1', item: ensalada });
r = await act({ type: 'table.item.add', tableId: 'B3', orderId: 'k-1', item: tostada });
const two = tableOrders(r.body.state, 'B3').find(o => o.items.length === 2);
const keyOf = l => JSON.stringify([l.itemId, l.modifiers || [], (l.courses || []).map(c => c.optionId)]);
const tostadaKey = keyOf(two.items.find(l => l.itemId === tostada.itemId));
r = await act({ type: 'table.item.remove', orderId: two.id, index: 0, key: tostadaKey }); // índice viejo
assert.ok(!tableOrders(r.body.state, 'B3').find(o => o.id === two.id).items.some(l => l.itemId === tostada.itemId), 'quita la tostada, no la ensalada');

r = await act({ type: 'table.cancel', tableId: 'B3' });

// Datos malos: rechazados sin tocar nada.
assert.equal((await act({ type: 'table.item.add', tableId: 'ZZ', item: tostada })).status, 400);
assert.equal((await act({ type: 'table.item.add', tableId: 'B1', item: { itemId: 'x' } })).status, 400);
assert.equal((await act({ type: 'table.item.remove', orderId: 'nope', index: 0 })).status, 400);

// Cancelar la mesa: se borra todo y queda rastro de lo anulado (no es venta).
r = await act({ type: 'table.cancel', tableId: 'B1' });
assert.equal(tableOrders(r.body.state, 'B1').length, 0);
assert.equal(r.body.state.voids[0].tableId, 'B1');
assert.equal(r.body.state.voids[0].total, 7);
assert.equal(r.body.state.paid.length, 0);

// Cobrar cuando el cliente se va: el cobro queda con sus productos.
await act({ type: 'table.item.add', tableId: 'B2', orderId: 'o-4', item: ensalada });
await act({ type: 'table.item.add', tableId: 'B2', orderId: 'o-5', item: ensalada });
r = await act({ type: 'table.item.add', tableId: 'B2', orderId: 'o-6', item: { ...tostada } });
const ids = tableOrders(r.body.state, 'B2').map(o => o.id);
r = await act({ type: 'table.account.close', tableId: 'B2', orderIds: ids, method: 'Efectivo' });
assert.equal(r.status, 200, JSON.stringify(r.body));
const paid = r.body.state.paid[0];
assert.equal(paid.tableId, 'B2');
assert.equal(paid.total, 16.2);
assert.deepEqual(paid.items.map(i => [i.name, i.qty]).sort(), [['Ensalada de la casa', 2], ['Tostada con tomate', 1]]);
assert.equal(tableOrders(r.body.state, 'B2').length, 0);

// Persistencia: lo guardado sigue ahí al reiniciar el servidor.
const again = new RestaurantRoom({ id: { toString: () => 'mesa' }, storage: createDiskStorage(tmp), blockConcurrencyWhile: fn => fn(), getWebSockets: () => [], acceptWebSocket() {} }, {});
await again.ready;
assert.equal(again.state.paid[0].total, 16.2);
assert.equal(again.state.voids[0].tableId, 'B1');

// Extras de un plato: nombre y precio configurables, sin duplicados, y un extra especial en la mesa.
{
  let x = await act({ type: 'menu.modifiers.set', id: 'tostada', modifiers: [{ name: 'Doble huevo', price: '1.5' }, { name: 'doble huevo', price: 9 }, { name: '  ', price: 3 }, { name: 'Sin cebolla', price: -2 }] });
  assert.equal(x.status, 200);
  const mods = x.body.state.menu.flatMap(c => c.items).find(i => i.id === 'tostada').modifiers;
  assert.deepEqual(mods.map(m => [m.name, m.price]), [['Doble huevo', 1.5], ['Sin cebolla', 0]]);
  x = await act({ type: 'menu.modifiers.set', id: 'nope', modifiers: [] });
  assert.equal(x.status, 400);
  x = await act({ type: 'table.item.add', tableId: 'M1', orderId: 'o-extra', item: { ...tostada, modifiers: ['con 3 bogavantes (+18,00 €)'], lineTotal: 20.2 } });
  const line = tableOrders(x.body.state, 'M1')[0].items[0];
  assert.deepEqual(line.modifiers, ['con 3 bogavantes (+18,00 €)']); assert.equal(line.lineTotal, 20.2);
}

// El cliente se arrepiente: con un local recién estrenado, sin ningún cobro todavía.
{
  const storage = createDiskStorage(path.join(tmp, 'nuevo'));
  const fresh = new RestaurantRoom({ id: { toString: () => 'nuevo' }, storage, blockConcurrencyWhile: fn => fn(), getWebSockets: () => [], acceptWebSocket() {} }, {});
  await fresh.ready;
  const send = async action => { const res = await fresh.fetch(new Request('https://x/api/action?shop=test', { method: 'POST', body: JSON.stringify(action) })); return { status: res.status, body: await res.json() }; };
  const order = (id, extra = {}) => ({ type: 'order.create', order: { id, tableId: 'T3', source: 'qr', total: 5.5, items: [{ itemId: 'americano', name: 'Americano', qty: 1, lineTotal: 3.5 }, { itemId: 'flan', name: 'Flan', qty: 1, lineTotal: 2 }], ...extra } });
  await send({ type: 'settings.update', patch: { instantPaymentAll: false } });
  await send(order('c-1')); let x = await send({ type: 'order.cancel', id: 'c-1' });
  assert.equal(x.status, 200, JSON.stringify(x.body)); assert.equal(x.body.state.orders.length, 0);
  assert.deepEqual([x.body.state.calls[0].tableId, x.body.state.calls[0].text], ['T3', 'ha cancelado su pedido'], 'el equipo se entera');
  const gone = x.body.state.voids[0]; assert.deepEqual([gone.total, gone.por, gone.comandas[0].id, gone.comandas[0].items.length], [5.5, 'cliente', 'c-1', 2], 'con sus platos, para avisar a cocina');
  const days = [...(await storage.list({ prefix: 'ventas:' })).values()]; assert.deepEqual(days.flatMap(d => d.anulados).map(v => v.por), ['cliente'], 'y queda en el libro');
  // No si ya se está preparando, si se pasó el tiempo o si lo apuntó el equipo
  await send(order('c-2')); await send({ type: 'order.item', id: 'c-2', index: 0, done: true }); assert.equal((await send({ type: 'order.cancel', id: 'c-2' })).status, 400);
  await send(order('c-3')); fresh.state.orders.find(o => o.id === 'c-3').cancelUntil = Date.now() - 60000; assert.equal((await send({ type: 'order.cancel', id: 'c-3' })).status, 400);
  await send(order('c-4', { source: 'staff' })); assert.equal((await send({ type: 'order.cancel', id: 'c-4' })).status, 400);
  assert.equal(fresh.state.orders.length, 3);

  // Si no se puede guardar (disco lleno), todo queda como estaba: pantalla, libro y siguiente cobro
  const put = storage.put, was = JSON.stringify(fresh.state), book = JSON.stringify(fresh.caja.totals());
  storage.put = async () => { throw new Error('disco lleno'); };
  for (const action of [{ type: 'table.cancel', tableId: 'T3' }, { type: 'order.pay', id: 'c-4', method: 'Efectivo' }, { type: 'table.item.add', tableId: 'M1', item: tostada }]) assert.equal((await send(action).catch(() => ({ status: 500 }))).status, 500);
  assert.equal(JSON.stringify(fresh.state), was); assert.equal(JSON.stringify(fresh.caja.totals()), book);
  storage.put = put; x = await send({ type: 'table.cancel', tableId: 'T3' }); assert.equal(x.status, 200); assert.equal(x.body.state.orders.length, 0);
}

console.log('mesa: guardado al momento, quitar, cancelar y cobro con historial OK');
process.exit(0);
