// Caja: cortes, libro de ventas e informes, en el local, en la web y entre los dos.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RestaurantRoom } from '../src/worker.js';
import { workDay, addDays, hourOf, salesReport, joinSessions } from '../src/caja.js';
import { createDiskStorage } from '../bridge/kouzina-local.mjs';
import Escpos from '../public/escpos.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kouzina-caja-'));
const CASH = 'Efectivo', CARD = 'Tarjeta · TPV externo', HOUR = 3600000, DAY = 24 * HOUR;
const VALID = { enabled:true, nif:'B12345674', legalName:'Prueba SL', address:'Calle 1', series:'T', defaultVatRate:10, entorno:'pruebas' };

// Reloj de las pruebas: se puede mover para cruzar la medianoche o cambiar de día.
const realNow = Date.now; let clock = null;
Date.now = () => (clock === null ? realNow() : clock);
const at = iso => { clock = Date.parse(iso); };

async function makeRoom(name, env = {}, seed = null) {
  const storage = createDiskStorage(path.join(tmp, name));
  if (seed) await storage.put(seed);
  const room = new RestaurantRoom({ id:{ toString:() => name }, storage, blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} }, env);
  await room.ready;
  const call = async (url, body, method = body ? 'POST' : 'GET', headers) => { const r = await room.fetch(new Request(`http://t${url}`, { method, headers, body:body ? JSON.stringify(body) : undefined })); return { status:r.status, ...(await r.json()) }; };
  const act = async (type, more = {}) => { const r = await call('/api/action', { type, ...more }); assert.equal(r.status, 200, `${type}: ${r.error}`); return r; };
  const fail = async (type, more = {}) => { const r = await call('/api/action', { type, ...more }); assert.notEqual(r.status, 200, `${type} debería fallar`); return r.error; };
  const price = Object.fromEntries(room.state.menu.flatMap(c => c.items.map(i => [i.id, i.price])));
  let n = 0;
  // order('M1', { tostada:2 }) → pedido tomado en sala; con { source:'qr' }, desde la carta.
  const order = async (tableId, items, more = {}) => {
    const id = `${name}-${++n}`, lines = Object.entries(items).map(([itemId, qty]) => ({ itemId, name:itemId, qty, lineTotal:Math.round(price[itemId] * qty * 100) / 100 }));
    await act('order.create', { order:{ id, tableId, source:'staff', items:lines, total:Math.round(lines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100, ...more } });
    return id;
  };
  const caja = async () => (await call('/api/caja')).caja;
  const close = async (more = {}) => { const c = await caja(); return act('cash.close', { n:c.n, esperado:c.efectivo.esperado, contado:c.efectivo.esperado, fondoSiguiente:c.fondo || 0, por:'Ana', ...more }); };
  return { room, storage, call, act, fail, order, caja, close, price };
}
// Cada desglose tiene que sumar exactamente el total.
function squares(r, label = '') {
  const cents = rows => rows.reduce((s, x) => s + Math.round(x.total * 100), 0), total = Math.round(r.total * 100);
  for (const key of ['porMetodo', 'porOrigen', 'porFamilia', 'productos', 'porDia', 'porHora', 'iva']) assert.equal(cents(r[key]), total, `${label} ${key} suma el total`);
  for (const v of r.iva) assert.equal(Math.round((v.base + v.cuota) * 100), Math.round(v.total * 100), 'base + cuota');
  for (const d of r.porDia) assert.equal(Math.round((d.efectivo + d.tarjeta + d.otros) * 100), Math.round(d.total * 100), 'día por forma de pago');
}

// ── El día de trabajo va de 4:00 a 4:00, hora de Madrid, en invierno y en verano ──
assert.equal(workDay(Date.parse('2026-12-26T02:30:00+01:00')), '2026-12-25');
assert.equal(workDay(Date.parse('2026-12-26T04:00:00+01:00')), '2026-12-26');
assert.equal(workDay(Date.parse('2026-07-01T03:59:59+02:00')), '2026-06-30');
assert.equal(workDay(Date.parse('2027-01-01T01:00:00+01:00')), '2026-12-31');
assert.equal(workDay(Date.parse('2026-10-25T03:30:00+01:00')), '2026-10-24', 'noche del cambio de hora');
assert.equal(hourOf(Date.parse('2026-07-01T03:59:59+02:00')), 3);
assert.equal(addDays('2026-12-31', 1), '2027-01-01');
assert.equal(typeof workDay(undefined), 'string', 'un cobro sin hora no rompe nada');

// ── Un día de caja: fondo, cobros, entradas y salidas, corte con descuadre ──
{
  at('2026-12-26T13:00:00+01:00');
  const t = await makeRoom('dia', { KOUZINA_LOCAL:true });
  let c = await t.caja();
  assert.deepEqual([c.n, c.fondo, c.ventas.total], [1, null, 0]);
  assert.match(await t.fail('cash.close', { n:1, esperado:0 }), /No hay cobros/);
  await t.act('cash.float', { importe:150, por:'Ana' });

  await t.act('order.pay', { id:await t.order('M1', { tostada:2, 'desayuno-chico':1 }), method:CASH });              // 8,90 en efectivo
  const qr = await t.order('M2', { 'menu-dia':1 }, { source:'qr' }), sala = await t.order('M2', { ensalada:1 });
  await t.act('table.account.close', { tableId:'M2', orderIds:[qr, sala], discountPercent:10, method:CARD });         // 20,50 − 10 % = 18,45
  await t.act('order.pay', { id:await t.order('Para recoger', { ensalada:2 }, { source:'qr', pickupCode:'1234' }), method:CARD }); // 14,00
  await t.act('table.account.close', { tableId:'M3', orderIds:[await t.order('M3', { tostada:1 })], courtesy:true });
  await t.order('M4', { ensalada:1 }); await t.act('table.cancel', { tableId:'M4' });
  const split = await t.order('M5', { tostada:3 });                                                                  // 6,60 en tres partes
  await t.act('order.pay.partial', { id:split, splitCount:3, amount:2.2, part:1, method:CASH });
  assert.match(await t.fail('order.pay.partial', { id:split, splitCount:3, amount:2.2, part:1, method:CASH }), /ya está cobrada/, 'un reintento no cobra dos veces');
  await t.act('order.pay.partial', { id:split, splitCount:3, amount:2.2, part:2, method:CARD });
  c = await t.caja();
  assert.equal(c.abiertas.total, 2.2, 'lo que queda por cobrar'); assert.equal(c.abiertas.mesas, 1);
  assert.equal(c.ventas.productos.find(p => p.id === 'tostada').uds, 2, 'la cuenta a medias aún no suma unidades');
  await t.act('order.pay.partial', { id:split, splitCount:3, amount:2.2, part:3, method:CASH });

  await t.act('cash.move', { id:'m1', tipo:'salida', importe:12.5, concepto:'Hielo', por:'Ana' });
  await t.act('cash.move', { id:'m1', tipo:'salida', importe:12.5, concepto:'Hielo', por:'Ana' });                    // reintento
  await t.act('cash.move', { id:'m2', tipo:'entrada', importe:20, concepto:'Cambio', por:'Luis' });
  await t.act('cash.move', { id:'m3', tipo:'salida', importe:99, concepto:'Me equivoqué' }); await t.act('cash.move.void', { id:'m3', por:'Ana' });
  assert.match(await t.fail('cash.move', { tipo:'salida', importe:0, concepto:'x' }), /importe/);
  assert.match(await t.fail('cash.move', { tipo:'salida', importe:5 }), /motivo/);
  await t.act('expense.create', { expense:{ id:'g1', concept:'Pan', amount:8, method:'cash', date:'2026-12-26' } });
  await t.act('expense.create', { expense:{ id:'g1', concept:'Pan', amount:8, method:'cash', date:'2026-12-26' } });  // reintento
  await t.act('expense.create', { expense:{ id:'g2', concept:'Luz', amount:80, method:'transfer', date:'2026-12-26' } });
  await t.act('expense.create', { expense:{ id:'g3', concept:'De la semana pasada', amount:30, method:'cash', date:'2026-12-19' } });

  c = await t.caja();
  squares(c.ventas, 'caja');
  assert.deepEqual([c.ventas.total, c.ventas.cobros, c.ventas.tickets], [47.95, 6, 4]);
  assert.deepEqual(c.efectivo, { fondo:150, cobros:13.3, entradas:20, salidas:12.5, gastos:8, esperado:162.8 });
  assert.equal(c.tarjeta, 34.65);
  assert.deepEqual(c.ventas.invitaciones, { n:1, total:2.2 }); assert.deepEqual(c.ventas.descuentos, { n:1, total:2.05 }); assert.deepEqual(c.ventas.anulados, { n:1, total:7 });
  const origin = Object.fromEntries(c.ventas.porOrigen.map(o => [o.origen, o.total]));
  assert.deepEqual(origin, { sala:21.8, recogida:14, qr:12.15 }, 'cada producto, por donde se pidió');
  assert.equal(c.ventas.productos.find(p => p.id === 'tostada').uds, 5); assert.equal(c.ventas.productos.find(p => p.id === 'ensalada').uds, 3);

  // Mientras alguien cuenta, entra otro cobro en efectivo desde otro dispositivo.
  await t.act('order.pay', { id:await t.order('M6', { ensalada:1 }), method:CASH });
  assert.match(await t.fail('cash.close', { n:1, esperado:162.8, contado:160, fondoSiguiente:150 }), /169,80 €/);
  assert.match(await t.fail('cash.close', { n:1, esperado:169.8, contado:100, fondoSiguiente:150 }), /solo hay 100,00 €/);
  const { corte } = await t.act('cash.close', { n:1, esperado:169.8, contado:165, billetes:{ 50:3, 10:1, 5:1, 0.01:0 }, datafono:34.65, fondoSiguiente:150, nota:'Falta un billete', por:'Ana' });
  assert.deepEqual([corte.efectivo.descuadre, corte.efectivo.retirada, corte.tarjeta.descuadre, corte.ventas.total], [-4.8, 15, 0, 54.95]);
  assert.deepEqual(corte.efectivo.billetes, { 5:1, 10:1, 50:3 });
  assert.match(await t.fail('cash.close', { n:1, esperado:169.8, contado:165 }), /otro dispositivo/, 'el mismo corte no se hace dos veces');
  c = await t.caja();
  assert.deepEqual([c.n, c.fondo, c.ventas.total, c.movs.length, c.ultimo.descuadre], [2, 150, 0, 0, -4.8]);
  const list = (await t.call('/api/caja')).cortes;
  assert.deepEqual([list.length, list[0].n, list[0].total, list[0].descuadre, list[0].por], [1, 1, 54.95, -4.8, 'Ana']);
  assert.equal((await t.call(`/api/caja/corte?clave=${list[0].clave}`)).corte.nota, 'Falta un billete');
  assert.equal((await t.call('/api/caja/corte?clave=corte:x')).status, 404);
  const day = await t.call('/api/ventas');
  squares(day, 'día'); assert.equal(day.total, 54.95); assert.equal(day.cortes.length, 1); assert.equal(day.hoy, '2026-12-26');
}

// ── Una noche que cruza las 0:00 y las 4:00, y dos cortes el mismo día ──
{
  at('2026-12-26T21:00:00+01:00');
  const t = await makeRoom('noche', { KOUZINA_LOCAL:true });
  await t.act('cash.float', { importe:100 });
  await t.act('order.pay', { id:await t.order('M1', { ensalada:1 }), method:CASH });
  at('2026-12-27T01:40:00+01:00'); await t.act('order.pay', { id:await t.order('M1', { ensalada:1 }), method:CASH });
  assert.equal((await t.call('/api/ventas?desde=2026-12-26')).total, 14, 'la 1:40 es de la noche del 26');
  assert.equal((await t.call('/api/ventas')).hoy, '2026-12-26');
  at('2026-12-27T04:20:00+01:00'); await t.act('order.pay', { id:await t.order('M1', { ensalada:1 }), method:CASH });
  const c = await t.caja(); assert.deepEqual([c.ventas.total, c.ventas.porDia.length, c.efectivo.esperado], [21, 2, 121], 'la caja sigue entera hasta el corte');
  at('2026-12-27T04:30:00+01:00'); const { corte } = await t.close({ fondoSiguiente:100 });
  assert.equal(corte.ventas.total, 21); assert.equal(corte.efectivo.retirada, 21);
  at('2026-12-27T14:00:00+01:00'); await t.act('order.pay', { id:await t.order('M2', { 'menu-dia':1 }), method:CASH });
  at('2026-12-27T17:00:00+01:00'); await t.close({ contado:null });
  const range = await t.call('/api/ventas?desde=2026-12-26&hasta=2026-12-27');
  squares(range, 'dos días'); assert.equal(range.total, 34.5); assert.deepEqual(range.cortes.map(x => x.n), [2, 1]);
  assert.equal(range.cortes[0].descuadre, null, 'corte sin recuento');
  assert.equal((await t.call('/api/ventas?desde=2026-12-27&hasta=2026-12-26')).status, 400);
  // El día en curso se compara con el de antes hasta esta misma hora; los ya cerrados, enteros.
  const before = async q => { const { anterior:a } = await t.call(`/api/ventas?${q}`); return [a.desde, a.hasta, a.total, a.cobros, a.aEstaHora]; };
  assert.deepEqual(await before('desde=2026-12-27'), ['2026-12-26', '2026-12-26', 0, 0, true], 'el 26 a las 17:00 no se había cobrado nada');
  at('2026-12-27T21:30:00+01:00'); assert.deepEqual(await before('desde=2026-12-27'), ['2026-12-26', '2026-12-26', 7, 1, true]);
  at('2026-12-28T12:00:00+01:00'); assert.deepEqual(await before('desde=2026-12-27'), ['2026-12-26', '2026-12-26', 14, 2, false]);
  assert.deepEqual(await before('desde=2026-12-26&antesDesde=2026-12-27&antesHasta=2026-12-27'), ['2026-12-27', '2026-12-27', 20.5, 2, false], 'con el periodo que se pida');
  assert.deepEqual(await before('desde=2026-12-28&hasta=2026-12-31&antesDesde=2026-12-24&antesHasta=2026-12-27'), ['2026-12-24', '2026-12-24', 0, 0, true], 'lo que aún no ha llegado no se compara');
  const partial = async q => (await t.call(`/api/ventas?desde=2026-12-28&${q}`)).anterior.parcial;
  assert.deepEqual([await partial('antesDesde=2026-12-26&antesHasta=2026-12-27'), await partial('antesDesde=2026-12-20&antesHasta=2026-12-27')], [false, true], 'un periodo de antes de la primera venta no está entero');
}
// ── Los cortes antiguos se piden de 60 en 60 ──
{
  const t = await makeRoom('cortes', { KOUZINA_LOCAL:true });
  for (let i = 0; i < 65; i++) { clock += DAY; await t.act('cash.move', { tipo:'entrada', importe:1, concepto:'Cambio' }); await t.close(); }
  const first = await t.call('/api/caja'), next = await t.call(`/api/caja/cortes?antes=${first.cortes.at(-1).clave}`);
  assert.deepEqual([first.cortes.length, first.cortes[0].n, first.mas, next.cortes.map(c => c.n), next.mas], [60, 65, true, [5, 4, 3, 2, 1], false]);
}
// ── Un ordenador que ya tenía ventas de una versión sin cortes de caja ──
{
  at('2026-12-26T16:00:00+01:00');
  const base = await makeRoom('antes', { KOUZINA_LOCAL:true }), { libro, caja, ...state } = structuredClone(base.room.state);
  const paid = (id, total, when, more = {}) => ({ id, tableId:'M1', total, method:CASH, paidAt:Date.parse(when), items:[{ name:'Café', qty:1 }], ...more });
  const invoice = { numSerie:'T2026-000007', tipo:'F2', importeTotal:9, lines:[{ name:'Vino', qty:2, total:9, vatRate:21 }] };
  state.paid = [paid('hoy', 9, '2026-12-26T14:00:00+01:00', { invoice, items:undefined }), paid('parte', 5, '2026-12-26T13:30:00+01:00', { partial:true, part:2, parts:2, method:CARD }), paid('parte', 5, '2026-12-26T13:00:00+01:00', { partial:true, part:1, parts:2 }), paid('nochebuena', 40, '2026-12-25T02:00:00+01:00'), paid('verano', 30, '2026-07-10T15:00:00+02:00')];
  state.voids = [{ id:'v', tableId:'M2', at:Date.parse('2026-12-26T13:10:00+01:00'), total:6, items:[] }];
  const t = await makeRoom('migrado', { KOUZINA_LOCAL:true }, { state }), c = await t.caja();
  assert.deepEqual([c.n, c.ventas.total, c.ventas.cobros, c.ventas.tickets, c.efectivo.cobros, c.ventas.anulados.n], [1, 19, 3, 2, 14, 1], 'los cobros de hoy entran en la primera caja');
  assert.deepEqual(c.ventas.iva.map(v => [v.tipo, v.total]), [[10, 10], [21, 9]], 'con el IVA de su factura');
  const year = await t.call('/api/ventas?desde=2026-01-01&hasta=2026-12-31'); squares(year, 'año');
  assert.deepEqual([year.total, year.cobros, year.porDia.map(d => d.dia)], [89, 5, ['2026-07-10', '2026-12-24', '2026-12-26']], 'y los anteriores están en su día');
  assert.deepEqual(t.room.state.paid.map(p => p.id), ['hoy', 'parte', 'parte', 'nochebuena'], 'en el estado, solo los últimos días');
}

// ── Se va la luz a media escritura: al arrancar se termina lo que faltaba ──
{
  at('2026-12-26T20:00:00+01:00');
  const env = { KOUZINA_LOCAL:true }, t = await makeRoom('apagon', env), saved = keys => Promise.all(keys.map(async k => [k, await t.storage.get(k)])).then(Object.fromEntries);
  await t.act('cash.float', { importe:100 }); await t.act('order.pay', { id:await t.order('M1', { ensalada:1 }), method:CASH });
  const day = 'ventas:2026-12-26', reopen = async (name, undone) => { const all = await saved(['state', day, 'libro', 'cortes', (await t.call('/api/caja')).cortes[0]?.clave].filter(Boolean)); const seed = { ...all, ...undone }; for (const k of Object.keys(seed)) if (seed[k] === undefined) delete seed[k]; return makeRoom(name, env, seed); };
  const before = await saved([day, 'libro']);
  await t.act('order.pay', { id:await t.order('M1', { 'menu-dia':1 }), method:CARD });
  for (const [name, undone] of [['sin-dia', before], ['sin-indice', { libro:before.libro }]]) {
    const again = await reopen(name, undone); assert.deepEqual([(await again.call('/api/ventas')).total, (await again.caja()).tarjeta, again.room.state.libro.total, again.room.state.libro.cobros], [20.5, 13.5, 2050, 2], name);
  }
  await t.close(); const again = await reopen('sin-cortes', { cortes:undefined, libro:before.libro });
  assert.deepEqual([(await again.call('/api/caja')).cortes.map(c => [c.n, c.total]), again.room.state.libro.cortes], [[[1, 20.5]], 1]);
}

// ── No se puede guardar (disco lleno): no queda nada a medias ──
{
  at('2026-12-26T21:00:00+01:00');
  const t = await makeRoom('lleno', { KOUZINA_LOCAL:true }), id = await t.order('M1', { ensalada:1 }), put = t.storage.put;
  t.storage.put = async () => { throw new Error('ENOSPC'); };
  await assert.rejects(t.call('/api/action', { type:'order.pay', id, method:CASH }), /ENOSPC/);
  t.storage.put = put;
  assert.deepEqual([(await t.call('/api/ventas')).total, t.room.state.orders.length, t.room.state.libro.cobros], [0, 1, 0]);
  await t.act('order.pay', { id, method:CASH }); assert.equal((await t.call('/api/ventas')).total, 7, 'y al repetirlo se cobra una vez');
  // Muchos cobros a la vez, desde varios dispositivos.
  const ids = []; for (let i = 0; i < 25; i++) ids.push(await t.order(`M${i % 9 + 1}`, { ensalada:1 }));
  const done = await Promise.all([...ids, ...ids].map(x => t.call('/api/action', { type:'order.pay', id:x, method:CASH })));
  assert.equal(done.filter(r => r.status === 200).length, 25); assert.deepEqual([(await t.call('/api/ventas')).cobros, t.room.state.libro.total], [26, 18200]);
}

// ── Cobros hechos en un dispositivo sin conexión, que llegan más tarde ──
{
  at('2026-12-26T22:00:00+01:00');
  const t = await makeRoom('sin-conexion', { KOUZINA_LOCAL:true }), a = await t.order('M1', { ensalada:1 }), b = await t.order('M2', { 'menu-dia':1 }), c = await t.order('M3', { tostada:1 });
  await t.act('order.pay', { id:a, method:CASH }); at('2026-12-26T23:30:00+01:00'); await t.close();
  at('2026-12-27T13:00:00+01:00');
  await t.act('order.pay', { id:b, method:CASH, offline:true, at:Date.parse('2026-12-26T22:40:00+01:00') });
  await t.act('order.pay', { id:c, method:CARD, offline:true, at:Date.parse('2027-01-05T00:00:00+01:00') }); // reloj mal puesto: cuenta la hora de llegada
  const open = await t.caja(); assert.deepEqual([open.n, open.ventas.total, open.tardios, open.ventas.sinConexion], [2, 15.7, { n:1, total:13.5 }, { n:2, total:15.7 }], 'entra en la caja abierta y se avisa');
  const night = await t.call('/api/ventas?desde=2026-12-26'); assert.deepEqual([night.total, night.porHora.map(h => h.hora)], [20.5, [22]], 'pero cuenta en la hora en que se cobró');
  assert.equal((await t.close()).corte.tardios.n, 1);
  // El mismo cobro enviado dos veces, porque la primera respuesta se perdió, cuenta una vez. Otro cobro de esa cuenta no entra.
  const again = { id:await t.order('M4', { tostada:1 }), method:CASH, op:'cobro-1' }; await t.act('order.pay', again);
  assert.equal((await t.act('order.pay', { ...again, offline:true, at:Date.now() })).repetido, true);
  assert.match(await t.fail('order.pay', { ...again, op:'cobro-2', offline:true, at:Date.now() }), /ya no está abierta/);
  assert.deepEqual([(await t.caja()).ventas.cobros, t.room.state.libro.cobros], [1, 4]);
}

// ── Factura de un cobro de hace días, cuando ya no está en el estado ──
{
  at('2026-12-10T14:00:00+01:00');
  const t = await makeRoom('factura', { KOUZINA_LOCAL:true }), customer = { name:'Cliente SL', nif:'A58818501', address:'Calle Mayor 1, 28001 Madrid' };
  const plain = await t.order('M1', { 'menu-dia':2 }); await t.act('order.pay', { id:plain, method:CASH });                     // sin tique fiscal
  await t.act('fiscal.update', { patch:VALID });
  const [x, y] = [await t.order('M2', { 'menu-dia':1 }), await t.order('M2', { ensalada:1 })];
  await t.act('order.pay.partial', { id:x, splitCount:2, amount:5, part:1, method:CARD });
  await t.act('table.account.close', { tableId:'M2', orderIds:[x, y], method:CASH });                                           // con tique
  for (let d = 11; d <= 26; d++) { at(`2026-12-${d}T14:00:00+01:00`); await t.act('order.pay', { id:await t.order('M1', { tostada:1 }), method:CASH }); }
  assert.ok(t.room.state.paid.length <= 3 && t.room.state.libro.cobros === 19, 'el estado no crece con los días');
  const day = await t.call('/api/ventas/cobros?dia=2026-12-10'), bill = day.cobros.find(p => p.tableId === 'M2' && !p.partial);
  assert.equal(day.cobros.length, 3);
  assert.match(await t.fail('invoice.fromPaid', { paidId:bill.id, customer }), /No se encontró/, 'sin el día no se busca en todo el libro');
  const full = await t.act('invoice.fromPaid', { paidId:bill.id, day:'2026-12-10', customer }), f3 = full.state.invoices.find(i => i.numSerie === full.invoices[0]);
  assert.deepEqual([f3.tipo, f3.importeTotal, f3.replaces.length], ['F3', 20.5, 1]);
  const f1 = await t.act('invoice.fromPaid', { paidId:plain, day:'2026-12-10', customer }); assert.equal(f1.state.invoices.find(i => i.numSerie === f1.invoices[0]).importeTotal, 27);
  const after = await t.call('/api/ventas/cobros?dia=2026-12-10');
  assert.deepEqual(after.cobros.map(p => p.invoice.tipo).sort(), ['F1', 'F3', 'F3'], 'la factura queda en todos los pagos de la cuenta'); assert.equal(after.cobros.length, 3);
  assert.match(await t.fail('invoice.fromPaid', { paidId:plain, day:'2026-12-10', customer }), /ya tiene factura/);
  assert.ok(t.room.state.paid.length <= 3);
}

// ── Un mes de ventas al azar: el IVA del informe es el de las facturas ──
{
  let seed = 7; const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  at('2026-11-02T13:00:00+01:00'); const t = await makeRoom('azar', { KOUZINA_LOCAL:true }); await t.act('fiscal.update', { patch:VALID });
  const items = t.room.state.menu.flatMap(c => c.items.map(i => ({ ...i, categoryId:c.id }))), ids = items.map(i => i.id);
  for (const [i, item] of items.entries()) await t.act('menu.item.save', { ...item, vatRate:[10, 21, 4][i % 3] });
  let paid = 0;
  for (let i = 0; i < 160; i++) {
    clock += 3600000 * (1 + random(5));
    const table = `M${1 + random(6)}`, pick = () => Object.fromEntries(Array.from({ length:1 + random(4) }, () => [ids[random(ids.length)], 1 + random(3)])), orders = [await t.order(table, pick(), random(3) ? {} : { source:'qr' })];
    if (random(2)) orders.push(await t.order(table, pick()));
    const total = () => t.room.state.orders.filter(o => o.tableId === table).reduce((s, o) => s + Number(o.remainingTotal ?? o.total), 0), kind = random(6), method = random(2) ? CASH : CARD;
    if (kind === 0 && orders.length === 1) { const parts = 2 + random(3), share = Math.floor(total() / parts * 100) / 100; for (let p = 1; p <= parts; p++) { await t.act('order.pay.partial', { id:orders[0], splitCount:parts, part:p, amount:p === parts ? total() : share, method:p % 2 ? CASH : CARD }); paid++; } }
    else if (kind === 1) { await t.act('order.pay.partial', { id:orders[0], splitCount:2, part:1, amount:1, method:CARD }); await t.act('table.account.close', { tableId:table, orderIds:orders, method }); paid += 2; }
    else { await t.act('table.account.close', { tableId:table, orderIds:orders, method, discountPercent:kind === 2 ? [5, 12.5, 33][random(3)] : 0 }); paid++; }
    if (!random(12)) await t.close({ contado:random(2) ? undefined : null });
  }
  const r = await t.call('/api/ventas?desde=2026-11-01&hasta=2026-12-31'); squares(r, 'al azar'); assert.equal(r.cobros, paid);
  const { invoices } = await t.call('/api/invoices'), vat = new Map();
  for (const inv of invoices) for (const d of inv.desglose) { const v = vat.get(d.vatRate) || [0, 0]; v[0] += Math.round(d.base * 100); v[1] += Math.round(d.cuota * 100); vat.set(d.vatRate, v); }
  assert.deepEqual(r.iva.map(v => [v.tipo, Math.round(v.base * 100), Math.round(v.cuota * 100)]), [...vat].sort((a, b) => a[0] - b[0]).map(([k, v]) => [k, ...v]), 'base y cuota, al céntimo');
  assert.deepEqual([vat.size, r.facturas.n, r.facturas.total], [3, invoices.length, r.total]);
  // Los cortes, uno detrás de otro, suman lo mismo que el informe.
  if ((await t.caja()).ventas.cobros) await t.close();
  const { cortes } = await t.call('/api/caja'); assert.equal(Math.round(cortes.reduce((s, c) => s + c.total, 0) * 100), Math.round(r.total * 100));
  assert.ok(cortes.length > 5 && cortes.every((c, i) => !i || c.n === cortes[i - 1].n - 1), 'numerados sin huecos');
  // Su tique cabe en el papel, sea ancho o estrecho.
  for (const { clave } of cortes) for (const width of [32, 42, 48]) {
    const { corte } = await t.call(`/api/caja/corte?clave=${clave}`), ticket = Escpos.cashTicket(corte, { fiscal:VALID });
    for (const [line] of Escpos.rowLines(ticket.rows, width)) assert.ok(line.length <= width, `«${line}» no cabe en ${width} columnas`);
    assert.ok(Escpos.buildTicketBytes(ticket, { codepage:'gbk', width }).length > 500);
  }
}

// ── Dos cajas abiertas que se juntan en una ──
{
  const a = { n:3, desde:50, fondo:null, movs:[{ id:'x', at:60 }], dias:['2026-12-26'], ultimo:{ clave:'corte:b', at:50 } }, b = { n:5, desde:40, fondo:80, movs:[{ id:'y', at:45 }], dias:['2026-12-25', '2026-12-26'], ultimo:{ clave:'corte:a', at:40 } };
  assert.deepEqual(joinSessions(a, b), { n:5, desde:40, fondo:80, movs:[{ id:'y', at:45 }, { id:'x', at:60 }], dias:['2026-12-25', '2026-12-26'], ultimo:{ clave:'corte:b', at:50 } });
  const fresh = { n:1, desde:99, fondo:null, movs:[], dias:[], ultimo:null }; assert.deepEqual(joinSessions(fresh, b), b); assert.deepEqual(joinSessions(a, null), a);
}
// ── Los avisos de «cuadra» y «falta» no toman el color de la marca: con una marca roja, todo parecería un error ──
for (const [rule] of fs.readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8').matchAll(/\.is-(?:ok|warn|alert|review)\{[^}]*\}/g)) assert.doesNotMatch(rule, /--brand/, rule);
clock = null;
fs.rmSync(tmp, { recursive:true, force:true });
console.log('Caja: cortes, libro de ventas e informes correctos.');
