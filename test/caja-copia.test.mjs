// Las ventas y los cortes del ordenador del local, iguales en la web: alta, cortes de
// internet, versiones anteriores en un lado o en el otro y copias incompletas.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RestaurantRoom } from '../src/worker.js';
import { createLocalServer, createDiskStorage } from '../bridge/kouzina-local.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kouzina-copia-'));
process.env.KOUZINA_BRIDGE_CONFIG = path.join(tmp, 'config.json');
const SECRET = 'secreto-de-prueba-123', CASH = 'Efectivo', CARD = 'Tarjeta · TPV externo', MINUTE = 60000;
const realNow = Date.now; let clock = Date.parse('2026-12-26T13:00:00+01:00');
Date.now = () => clock;

let n = 0;
function client(fetcher) {
  const call = async (url, body, method = body ? 'POST' : 'GET', headers) => { const r = await fetcher(new Request(`http://t${url}`, { method, headers, body:body ? JSON.stringify(body) : undefined })); return { status:r.status, ...(await r.json()) }; };
  const act = async (type, more = {}) => { const r = await call('/api/action', { type, ...more }); assert.equal(r.status, 200, `${type}: ${r.error}`); return r; };
  // sell('M1', 7, CASH): toma nota y cobra
  const sell = async (tableId, total, method, more = {}) => { const id = `p${++n}`; await act('order.create', { order:{ id, tableId, source:'staff', total, items:[{ itemId:'ensalada', name:'Ensalada', qty:1, lineTotal:total }] } }); return act('order.pay', { id, method, ...more }); };
  const close = async (more = {}) => { const { caja:c } = await call('/api/caja'); return act('cash.close', { n:c.n, esperado:c.efectivo.esperado, contado:c.efectivo.esperado, fondoSiguiente:c.fondo || 0, por:'Ana', ...more }); };
  return { call, act, sell, close };
}
async function makeCloud(name) {
  const storage = createDiskStorage(path.join(tmp, name));
  const start = async () => { const room = new RestaurantRoom({ id:{ toString:() => name }, storage, blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} }, { KOUZINA_HUB_SECRET:SECRET }); await room.ready; return room; };
  const cloud = { room:await start(), storage, restart:async () => { cloud.room = await start(); } };
  return Object.assign(cloud, client(request => cloud.room.fetch(request)));
}
// `net.block(url, init)` devuelve una respuesta (o lanza) para simular fallos de la conexión.
async function makeLocal(name, cloud, net = {}) {
  const requests = [];
  const cloudFetch = async (url, init = {}) => {
    const route = new URL(url).pathname.replace('/api/hub/', ''); requests.push(`${init.method || 'GET'} ${route}`);
    const blocked = await net.block?.(route, init); if (blocked) return blocked;
    return cloud.room.fetch(new Request(url, { method:init.method || 'GET', headers:init.headers, body:init.body }));
  };
  const server = await createLocalServer({ config:{ shop:'local', token:'token-de-prueba-123', cloudUrl:'https://nube.example', hubSecret:SECRET, syncIntervalMs:3600000 }, dataDir:path.join(tmp, name, 'local'), cloudFetch, listPrinters:async () => [], scan:async () => [], log:() => {}, printNetwork:async (host, port, bytes) => { net.paper?.push(Buffer.from(bytes).toString('latin1')); } });
  await new Promise(r => server.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.server.address().port}`;
  const sync = async (times = 1) => { for (let i = 0; i < times; i++) await server.syncOnce(); return server.status; };
  const stop = () => { server.server.closeAllConnections(); server.server.close(); };
  return { ...server, ...client(async request => fetch(request.url.replace('http://t', base), { method:request.method, headers:request.headers, body:request.body ? await request.text() : undefined })), sync, stop, requests };
}
const noInternet = () => { throw new TypeError('fetch failed'); };
// Las mismas cuentas en los dos lados, salvo el aviso de la copia.
async function same(local, cloud, query = '?desde=2026-12-01&hasta=2026-12-31') {
  const [a, b] = [await local.call(`/api/ventas${query}`), await cloud.call(`/api/ventas${query}`)];
  delete a.copia; const { copia } = b; delete b.copia; assert.deepEqual(b, a, 'la web da las mismas ventas');
  const [x, y] = [await local.call('/api/caja'), await cloud.call('/api/caja')];
  assert.deepEqual([y.caja, y.cortes], [x.caja, x.cortes], 'y la misma caja');
  assert.deepEqual([copia.tipo, copia.faltan, copia.importe, copia.cortes], ['copia', 0, 0, 0]);
  return a;
}

// ── Los dos lados tenían ventas y la caja abierta antes de conectarse ──
{
  const cloud = await makeCloud('alta-nube'), net = { block:noInternet }, local = await makeLocal('alta', cloud, net);
  await cloud.act('cash.float', { importe:50 }); await cloud.sell('M1', 10, CASH); await cloud.close();
  await cloud.act('cash.move', { tipo:'salida', importe:5, concepto:'Hielo' }); await cloud.sell('M1', 20, CARD);
  await local.act('cash.float', { importe:100 }); await local.sell('M2', 30, CASH);
  clock += MINUTE; await local.sync(); assert.equal(local.status.cloud.online, false);
  net.block = null; await local.sync(2); assert.equal(local.status.cloud.lastError, '');
  const { caja, copia } = await local.call('/api/caja');
  assert.deepEqual([caja.n, caja.ventas.total, caja.efectivo], [2, 50, { fondo:100, cobros:30, entradas:0, salidas:5, gastos:0, esperado:125 }], 'una sola caja abierta con lo de los dos lados');
  assert.deepEqual([copia.nube, copia.faltan, copia.cortes], [true, 0, 0]);
  const month = await same(local, cloud); assert.deepEqual([month.total, month.cobros, month.cortes.length], [60, 3, 1]);
  await local.close({ contado:120 }); await local.sync(); await same(local, cloud);
  // La web ya no cobra ni cierra: solo mira.
  for (const type of ['cash.float', 'cash.move', 'cash.move.void', 'cash.drawer', 'cash.close']) assert.equal((await cloud.call('/api/action', { type, importe:1, tipo:'entrada', concepto:'x' })).status, 409, type);
  // Pero anular una mesa desde la web sí llega al libro del local, una vez.
  await local.act('order.create', { order:{ id:'anular', tableId:'M9', source:'staff', total:8, items:[{ itemId:'x', name:'Caña', qty:1, lineTotal:8 }] } }); await local.sync();
  await cloud.act('table.cancel', { tableId:'M9' }); await local.sync(2);
  assert.deepEqual((await same(local, cloud)).anulados, { n:1, total:8 });

  // Se va internet: el local sigue; la web enseña lo último que recibió y desde cuándo.
  net.block = noInternet; const lost = clock; clock += 30 * MINUTE;
  await local.sell('M1', 12, CASH); await local.close(); await local.sync();
  let web = await cloud.call('/api/ventas'); assert.equal(web.total, 60); assert.ok(web.copia.visto <= lost, 'última vez que el local habló con la web');
  let mine = (await local.call('/api/caja')).copia; assert.deepEqual([mine.conectada, mine.faltan, mine.importe, mine.cortes], [false, 1, 12, 1], 'el local sabe qué le falta a la web');
  net.block = null; clock += MINUTE; await local.sync(); assert.equal((await same(local, cloud)).total, 72);
  mine = (await local.call('/api/caja')).copia; assert.deepEqual([mine.conectada, mine.faltan, mine.cortes], [true, 0, 0]);

  // Falla solo la subida de ventas: los pedidos siguen pasando y la web dice cuánto le falta.
  net.block = (route, init) => (route === 'libro' && init.method === 'PUT' ? new Response('{"error":"no"}', { status:500 }) : null);
  await local.sell('M1', 4, CASH); await local.sync();
  assert.equal(local.status.cloud.online, true); web = await cloud.call('/api/ventas');
  assert.deepEqual([web.total, web.copia.faltan, web.copia.importe], [72, 1, 4], 'faltan cobros por llegar');
  assert.match((await local.call('/api/caja')).copia.error, /500/);
  net.block = null; await local.sync(); assert.equal((await cloud.call('/api/ventas')).copia.faltan, 1, 'espera un minuto antes de repetir');
  clock += 2 * MINUTE; await local.sync(2); assert.equal((await same(local, cloud)).total, 76);

  // Un cobro que entra mientras se está subiendo el día no se pierde.
  net.block = async (route, init) => { if (route === 'libro' && init.method === 'PUT') { net.block = null; await local.sell('M3', 6, CARD); } };
  await local.sell('M1', 5, CASH); await local.sync(3); assert.equal((await same(local, cloud)).total, 87);

  // La web pierde un día (una copia vieja restaurada, por ejemplo): se compara y se repone.
  await cloud.storage.delete('ventas:2026-12-26'); const book = await cloud.storage.get('libro'); await cloud.storage.put('libro', { ...book, dias:{}, cobros:0, total:0 }); await cloud.restart();
  assert.equal((await cloud.call('/api/ventas')).copia.faltan, 7);
  clock += MINUTE; await local.sell('M1', 1, CASH); await local.sync(3); assert.equal((await same(local, cloud)).total, 88);
  assert.equal((await cloud.call('/api/caja/corte?clave=' + (await local.call('/api/caja')).cortes[0].clave)).corte.n, 3);

  // El local se retira: la web vuelve a mandar y sigue con sus cuentas donde estaban.
  await cloud.call('/api/hub/snapshot?shop=local', null, 'DELETE', { 'x-kouzina-hub':SECRET });
  await cloud.sell('M1', 2, CASH); const after = await cloud.call('/api/ventas'); assert.deepEqual([after.total, after.copia.tipo], [90, 'web']);
  assert.equal((await cloud.close()).corte.n, 4);
  local.stop();
}

// ── La web publicada aún no conoce los cortes de caja; luego se publica la nueva ──
{
  const cloud = await makeCloud('vieja-nube'), net = {}, local = await makeLocal('vieja', cloud, net);
  net.block = async (route, init) => {
    if (route === 'libro') return new Response('{"error":"Not found"}', { status:404 });
    if (route !== 'snapshot') return null;
    const r = await cloud.room.fetch(new Request('https://nube.example/api/hub/snapshot?shop=local', { method:'PUT', headers:init.headers, body:init.body })), { ok, pending } = await r.json();
    return Response.json({ ok, pending });
  };
  await local.act('cash.float', { importe:100 }); await local.sell('M1', 10, CASH); await local.close(); await local.sell('M1', 20, CARD); await local.sync(2);
  assert.equal(local.status.cloud.online, true, 'los pedidos siguen funcionando con la web antigua');
  const { copia } = await local.call('/api/caja'); assert.deepEqual([copia.nube, copia.webAntigua, copia.faltan], [true, true, undefined]);
  assert.equal(local.requests.filter(r => r === 'POST libro').length, 1, 'no insiste en cada vuelta');
  net.block = null; await cloud.restart();
  const web = await cloud.call('/api/ventas'); assert.deepEqual([web.copia.faltan, web.copia.cortes], [2, 1], 'la web nueva sabe que le falta todo');
  clock += 11 * MINUTE; await local.sync(2); assert.equal((await same(local, cloud)).total, 30);
  assert.equal((await local.call('/api/caja')).copia.webAntigua, false);
  local.stop();
}

// ── La web está al día y el ordenador del local sigue con la versión 2.1 ──
{
  const cloud = await makeCloud('nueva-nube'), headers = { 'x-kouzina-hub':SECRET };
  const paid = (id, total, at, more = {}) => ({ id, tableId:'M1', total, method:CASH, paidAt:Date.parse(at), items:[{ name:'Ensalada', qty:1 }], ...more });
  const { libro, caja, ...old } = structuredClone(cloud.room.state), list = [paid('c', 9, '2026-12-26T12:00:00+01:00'), paid('b', 8, '2026-12-24T12:00:00+01:00'), paid('a', 7, '2026-11-02T12:00:00+01:00')];
  const send = state => cloud.call('/api/hub/snapshot?shop=local', { state, ack:[], hub:{ version:'2.1.1' } }, 'PUT', headers);
  await cloud.call('/api/hub/adopt?shop=local', {}, 'POST', headers);
  assert.equal((await send({ ...old, paid:list })).status, 200);
  let year = await cloud.call('/api/ventas?desde=2026-01-01&hasta=2026-12-31');
  assert.deepEqual([year.total, year.cobros, year.copia.sinCaja, year.copia.version], [24, 3, true, '2.1.1']);
  assert.equal((await cloud.call('/api/caja')).caja, null, 'sin caja abierta: hay que actualizar el local');
  list[0].invoice = { numSerie:'T2026-000001', tipo:'F2', importeTotal:9, lines:[{ name:'Ensalada', qty:1, total:9, vatRate:10 }] };
  await send({ ...old, paid:[paid('d', 5, '2026-12-26T12:30:00+01:00'), ...list] }); year = await cloud.call('/api/ventas?desde=2026-01-01&hasta=2026-12-31');
  assert.deepEqual([year.total, year.cobros, year.facturas.n], [29, 4, 1], 'suma lo nuevo sin repetir lo que ya tenía');
  assert.ok(cloud.room.state.paid.length < 4, 'el estado de la web no crece sin límite');
}

// ── Un local con meses de ventas se conecta por primera vez: se sube por partes ──
{
  const cloud = await makeCloud('meses-nube'), net = { block:noInternet }, local = await makeLocal('meses', cloud, net);
  const items = Array.from({ length:12 }, (_, i) => ({ itemId:`p${i}`, name:`Producto con un nombre largo ${i}`, qty:1, lineTotal:1, vatRate:10 }));
  const files = {}; let total = 0;
  for (let d = 0; d < 45; d++) {
    const start = Date.parse('2026-11-10T13:00:00+01:00') + d * 1440 * MINUTE;
    const day = new Date(start).toISOString().slice(0, 10);
    files[`ventas:${day}`] = { rev:1, anulados:[], cobros:Array.from({ length:40 }, (_, i) => ({ id:`${day}-${i}`, tableId:'M1', total:12, method:i % 2 ? CASH : CARD, paidAt:start + i * MINUTE, items, origin:'sala', caja:1 })) }; total += 480;
  }
  await local.room.caja.receive(files); await local.sell('M1', 3, CASH); total += 3;
  net.block = null; await local.sync();
  const first = await cloud.call('/api/ventas?desde=2026-11-01&hasta=2026-12-31');
  assert.ok(first.copia.faltan > 0 && first.copia.faltan < 1801, `se sube de poco en poco (faltan ${first.copia.faltan})`);
  assert.equal(first.porDia.at(-1).dia, '2026-12-26', 'primero lo más reciente');
  await local.sync(12); const all = await same(local, cloud, '?desde=2026-11-01&hasta=2026-12-31'); assert.deepEqual([all.total, all.cobros], [total, 1801]);
  const before = local.requests.length; await local.sync(3);
  assert.deepEqual([...new Set(local.requests.slice(before))], ['GET inbox'], 'sin novedades no se vuelve a subir nada');

  // Ordenador nuevo del mismo restaurante: se baja las ventas de la web por páginas.
  await cloud.call('/api/hub/snapshot?shop=local', null, 'DELETE', { 'x-kouzina-hub':SECRET });
  const other = await makeLocal('ordenador-nuevo', cloud); await other.sync(2); assert.equal(other.status.cloud.lastError, '');
  assert.ok(other.requests.filter(r => r === 'GET libro').length > 1, 'en varias páginas');
  assert.deepEqual([(await other.call('/api/ventas?desde=2026-11-01&hasta=2026-12-31')).total, (await other.call('/api/caja')).caja.ventas.total], [total, 3]);
  await same(other, cloud, '?desde=2026-11-01&hasta=2026-12-31');
  other.stop(); local.stop();
}

// ── La impresora y el cajón del local: cada cosa una vez ──
{
  const paper = [], local = await makeLocal('impresora', await makeCloud('impresora-nube'), { paper, block:noInternet });
  local.saveHardware([{ id:'cash', enabled:true, connection:'network', address:'192.168.1.200', port:'9100', drawer:true, width:48 }]);
  // Lo impreso desde la última vez: [aperturas del cajón, tiques]
  const printed = async () => { await new Promise(r => setTimeout(r, 120)); const jobs = paper.splice(0), tickets = jobs.filter(j => j.length > 60); return [jobs.length - tickets.length, tickets.map(j => /CORTE|TOTAL/i.exec(j)?.[0].toUpperCase() || 'otro')]; };
  await local.act('order.create', { order:{ id:'mesa', tableId:'M1', source:'staff', total:9, items:[{ itemId:'x', name:'Ensalada', qty:1, lineTotal:9 }] } }); await printed();
  const pay = { id:'mesa', method:CASH, op:'cobro-1' };
  await local.act('order.pay', pay); assert.deepEqual(await printed(), [1, ['TOTAL']]);
  await local.act('order.pay', { ...pay, offline:true, at:clock }); assert.deepEqual(await printed(), [0, []], 'repetir un envío no imprime ni abre el cajón');
  await local.act('cash.move', { tipo:'salida', importe:4, concepto:'Hielo' }); assert.deepEqual(await printed(), [1, []]);
  await local.act('cash.drawer'); assert.deepEqual(await printed(), [1, []]);
  await local.close(); assert.deepEqual(await printed(), [0, ['CORTE']]);
  local.stop();
}

Date.now = realNow;
fs.rmSync(tmp, { recursive:true, force:true });
console.log('Copia de las ventas y los cortes en la web: igual que en el local.');
process.exit(0);
