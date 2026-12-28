// Kouzina Local: el ordenador del local funciona sin internet, imprime y abre
// el cajón por la red local y se sincroniza con la nube al volver la conexión.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createLocalServer, createDiskStorage, lanForPhones, routeAddress } from '../bridge/kouzina-local.mjs';
import { RestaurantRoom } from '../src/worker.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kz-local-'));
process.env.KOUZINA_BRIDGE_CONFIG = path.join(tmp, 'bridge.json');
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(25); } return false; };

// 1) Almacenamiento en disco compatible con el Durable Object
{
  const st = createDiskStorage(path.join(tmp, 'disk'));
  await st.put('state', { a: 1 }); await st.put({ 'inv:F1': { n: 1 }, 'inv:F2': { n: 2 }, other: true });
  assert.deepEqual(await st.get('state'), { a: 1 });
  assert.equal((await st.list({ prefix: 'inv:' })).size, 2);
  const again = createDiskStorage(path.join(tmp, 'disk'));
  assert.deepEqual((await again.get(['inv:F1', 'nope'])).get('inv:F1'), { n: 1 });
}

// 2) Impresora de red simulada (puerto 9100)
const jobs = [];
const printer = net.createServer(sock => { const chunks = []; sock.on('data', c => chunks.push(c)); sock.on('end', () => jobs.push(Buffer.concat(chunks))); });
await new Promise(r => printer.listen(0, '127.0.0.1', r));
const printerPort = printer.address().port;

// 3) Nube simulada: el mismo Durable Object, con su propio disco
const cloudRoom = new RestaurantRoom({ id: { toString: () => 'cloud' }, storage: createDiskStorage(path.join(tmp, 'cloud')), blockConcurrencyWhile: fn => fn(), getWebSockets: () => [], acceptWebSocket() {} }, { KOUZINA_HUB_SECRET: 'secreto-de-prueba-123' });
await cloudRoom.ready;
let internet = true;
const cloudFetch = async (url, init = {}) => {
  if (!internet) throw new TypeError('fetch failed');
  return cloudRoom.fetch(new Request(url, { method: init.method || 'GET', headers: init.headers, body: init.body }));
};
const cloudAction = async action => cloudRoom.fetch(new Request('https://nube/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify(action) }));

// Antes de instalar el servidor, la nube ya tenía un pedido abierto y una factura.
await cloudAction({ type: 'settings.update', patch: { instantPaymentAll: false } });
await cloudAction({ type: 'fiscal.update', patch: { enabled: true, nif: 'B12345674', legalName: 'El Rincón SL', tradeName: 'El Rincón' } });
await cloudAction({ type: 'order.create', order: { id: 'nube-1', tableId: 'M1', total: 9, source: 'staff', items: [{ itemId: 'x', name: 'Croquetas', qty: 1, lineTotal: 9 }] } });
await cloudAction({ type: 'order.create', order: { id: 'nube-2', tableId: 'M2', total: 4, source: 'staff', items: [{ itemId: 'x', name: 'Caña', qty: 2, lineTotal: 4 }] } });
await cloudAction({ type: 'order.pay', id: 'nube-2', method: 'Tarjeta' });
const cloudLast = cloudRoom.state.vfLast;
assert.ok(cloudLast, 'la nube emitió una factura');

// 4) Servidor del local
const config = { shop: 'el-rincon', token: 'token-de-prueba-123', cloudUrl: 'https://nube.example', hubSecret: 'secreto-de-prueba-123', syncIntervalMs: 3600000, port: 0 };
const logs = [];
const local = await createLocalServer({ config, dataDir: path.join(tmp, 'local', 'el-rincon'), cloudFetch, listPrinters: async () => [{ name: 'POS-80', driver: 'Generic / Text Only' }], scan: async () => [{ host: '127.0.0.1', port: printerPort }], log: (...a) => logs.push(a.join(' ')) });
await new Promise(r => local.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${local.server.address().port}`;
const api = async (p, init = {}) => { const r = await fetch(base + p, { ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } }); return { status: r.status, body: await r.json().catch(() => null) }; };
const act = action => api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify(action) });

// Sin ?shop redirige al local del servidor y sirve la app
{
  const r = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/?shop=el-rincon');
  const html = await (await fetch(base + '/?shop=el-rincon')).text();
  assert.match(html, /escpos\.js/);
}

// Configuración de impresoras en el servidor (vale para todas las tablets)
assert.equal((await api('/api/hub/hardware', { method: 'PUT', body: JSON.stringify([
  { id: 'kitchen', enabled: true, connection: 'network', address: '127.0.0.1', port: String(printerPort), codepage: 'cp858', width: 42 },
  { id: 'cash', enabled: true, connection: 'network', address: '127.0.0.1', port: String(printerPort), codepage: 'cp858', width: 42, drawer: true }
]) })).status, 200);
assert.equal((await api('/api/hub/printers')).body.printers[0].name, 'POS-80');
assert.equal((await api('/api/hub/scan')).body.printers[0].port, printerPort);

// Alta en la nube: continúa pedidos y facturación de la nube
await local.syncOnce();
assert.equal(local.status.cloud.online, true, local.status.cloud.lastError);
assert.ok(local.room.state.orders.some(o => o.id === 'nube-1'), 'trae los pedidos abiertos de la nube');
assert.equal(local.room.state.vfLast.huella, cloudLast.huella, 'continúa la cadena de huellas');
assert.equal((await api('/api/invoices')).body.invoices.length, 1, 'importa el registro de facturas');
assert.equal(cloudRoom.state.hub.managed, true);
assert.equal(jobs.length, 0, 'lo que ya estaba en cocina no se reimprime');

// WebSocket en tiempo real
const ws = new WebSocket(base.replace('http', 'ws') + '/api/realtime?shop=el-rincon');
const messages = [];
ws.addEventListener('message', e => messages.push(JSON.parse(e.data)));
assert.ok(await until(() => messages.some(m => m.type === 'state')), 'estado inicial por WebSocket');

// 5) SE CAE INTERNET: el local sigue tomando pedidos, imprimiendo y cobrando
internet = false;
await local.syncOnce();
assert.equal(local.status.cloud.online, false);

const before = messages.length;
assert.equal((await act({ type: 'order.create', order: { id: 'l-1', tableId: 'M3', total: 12.5, source: 'staff', items: [{ itemId: 'x', name: 'Ración de jamón', qty: 1, lineTotal: 12.5 }] } })).status, 200);
assert.equal((await act({ type: 'order.status', id: 'l-1' })).status, 200);
assert.ok(await until(() => jobs.length >= 1), 'comanda impresa en cocina sin internet');
assert.match(jobs[0].toString('latin1'), /jam.n/i);
assert.ok(await until(() => messages.length > before), 'las tablets reciben el cambio');

// Reimprimir no duplica la comanda automática
await act({ type: 'order.item', id: 'l-1', index: 0, done: true });
await wait(150);
assert.equal(jobs.length, 1, 'cada comanda se imprime una sola vez');

const pay = await act({ type: 'order.pay', id: 'l-1', method: 'Efectivo' });
assert.equal(pay.status, 200, JSON.stringify(pay.body));
assert.equal(pay.body.invoices.length, 1, 'factura emitida sin internet');
assert.ok(await until(() => jobs.length >= 3), 'cajón y factura impresos');
const kick = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);
assert.ok(jobs.some(j => j.includes(kick)), 'orden de apertura del cajón');
assert.ok(jobs.some(j => /FACTURA SIMPLIFICADA/i.test(j.toString('latin1'))), 'factura impresa');
const localNum = pay.body.invoices[0];
assert.equal(local.room.state.vfLast.numSerie, localNum);
assert.equal((await api('/api/verifactu/verify')).body.ok, true, 'cadena íntegra');

// Pagar con tarjeta no abre el cajón
const jobsBeforeCard = jobs.length;
await act({ type: 'order.pay', id: 'nube-1', method: 'Tarjeta' });
await wait(200);
assert.ok(!jobs.slice(jobsBeforeCard).some(j => j.includes(kick)), 'tarjeta: sin cajón');

// Impresión manual desde una tablet (prueba y cajón)
assert.equal((await api('/api/print', { method: 'POST', body: JSON.stringify({ station: 'cash', ticket: { header: 'Prueba', lines: ['Tildes: áéíóú ñ €'] } }) })).status, 200);
assert.equal((await api('/api/print', { method: 'POST', body: JSON.stringify({ station: 'cash', drawer: true }) })).status, 200);
assert.equal((await api('/api/print', { method: 'POST', body: JSON.stringify({ station: 'barra', ticket: { header: 'x' } }) })).status, 502);

// Mientras tanto entra un pedido QR en la nube
internet = true; // la nube recibe el pedido del cliente…
assert.equal((await cloudAction({ type: 'order.create', order: { id: 'qr-1', tableId: 'M5', total: 3, items: [{ itemId: 'x', name: 'Café', qty: 1, lineTotal: 3 }] } })).status, 200);
// …y en la nube ya no se puede cobrar: lo hace el local
assert.equal((await cloudAction({ type: 'order.pay', id: 'qr-1', method: 'Efectivo' })).status, 409);

// 6) VUELVE INTERNET: el pedido QR llega al local (y se imprime) y la nube recibe la copia
const jobsBeforeSync = jobs.length;
await local.syncOnce();
assert.equal(local.status.cloud.online, true, local.status.cloud.lastError);
assert.ok(local.room.state.orders.some(o => o.id === 'qr-1'), 'pedido QR en el local');
assert.ok(await until(() => jobs.length > jobsBeforeSync), 'pedido QR impreso en cocina');
assert.ok(!cloudRoom.state.orders.some(o => o.id === 'l-1'), 'el pedido cobrado ya no está abierto en la nube');
assert.equal(cloudRoom.state.vfLast.numSerie, local.room.state.vfLast.numSerie, 'la nube tiene la copia de la facturación');
assert.equal((await cloudFetch('https://nube.example/api/hub/inbox?shop=el-rincon', { headers: { 'x-kouzina-hub': 'secreto-de-prueba-123' } }).then(r => r.json())).items.length, 0, 'buzón vaciado');

// Seguridad: la nube rechaza claves incorrectas; la configuración solo desde el propio ordenador
assert.equal((await cloudFetch('https://nube.example/api/hub/inbox?shop=el-rincon', { headers: { 'x-kouzina-hub': 'otra' } })).status, 401);
assert.equal((await api('/api/hub/info')).body.cloudUrl, 'https://nube.example');

// 7) Reinicio del ordenador: no se pierde nada ni se reimprime
ws.close();
await new Promise(r => local.server.close(r));
const jobsBeforeRestart = jobs.length;
const local2 = await createLocalServer({ config, dataDir: path.join(tmp, 'local', 'el-rincon'), cloudFetch, log: () => {} });
assert.equal(local2.room.state.vfLast.numSerie, local.room.state.vfLast.numSerie, 'facturación intacta tras reiniciar');
assert.ok(local2.room.state.orders.some(o => o.id === 'qr-1'));
await local2.applyAction({ type: 'order.item', id: 'qr-1', index: 0, done: true });
await wait(200);
assert.equal(jobs.length, jobsBeforeRestart, 'tras reiniciar no se reimprime nada');
local2.server.close();

// 8) Fidelidad a través del servidor del local: reenvía la contraseña de una nube protegida (staging)
{
  const seen = [];
  const fakeCloud = async (url, init = {}) => {
    seen.push({ url, auth: init.headers?.authorization || '' });
    if (!init.headers?.authorization) return new Response('Unauthorized', { status: 401, headers: { 'www-authenticate': 'Basic realm="x"' } });
    return Response.json({ ok: true, card: { stamps: 1 } });
  };
  const cfg3 = { ...config, cloudUrl: 'https://admin:admin123@nube.example', port: 0 };
  const local3 = await createLocalServer({ config: cfg3, dataDir: path.join(tmp, 'local3'), cloudFetch: fakeCloud, log: () => {} });
  await new Promise(r => local3.server.listen(0, '127.0.0.1', r));
  const port3 = local3.server.address().port;
  const r = await fetch(`http://127.0.0.1:${port3}/api/loyalty/stamp?shop=el-rincon`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'AB12', count: 1 }) });
  assert.equal(r.status, 200, 'sellar a través del local con nube protegida');
  assert.equal(seen.at(-1).auth, 'Basic ' + Buffer.from('admin:admin123').toString('base64'));
  assert.ok(seen.at(-1).url.startsWith('https://nube.example/api/loyalty/stamp'), 'sin la contraseña en la URL');
  local3.server.close();
  const cfg4 = { ...config, cloudUrl: 'https://nube.example', port: 0 };
  const local4 = await createLocalServer({ config: cfg4, dataDir: path.join(tmp, 'local4'), cloudFetch: fakeCloud, log: () => {} });
  await new Promise(r => local4.server.listen(0, '127.0.0.1', r));
  const r4 = await fetch(`http://127.0.0.1:${local4.server.address().port}/api/loyalty/stamp?shop=el-rincon`, { method: 'POST', body: '{}' });
  assert.equal(r4.status, 502); assert.match((await r4.json()).error, /usuario y contraseña/);
  local4.server.close();
}

// 9) Impresora apagada: las pantallas dicen qué no ha salido, y se vuelve a imprimir una sola vez
{
  let on = true; const out = [];
  const printNetwork = async (_host, _port, data) => { if (on) return out.push(data.toString('latin1')); throw Object.assign(new Error('apagada'), { sent: true }); };
  const shop = await createLocalServer({ config: { shop: 'el-rincon', token: 'token-de-prueba-123', port: 0 }, dataDir: path.join(tmp, 'local5', 'el-rincon'), printNetwork, log: () => {} });
  await new Promise(r => shop.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${shop.server.address().port}`, post = async (p, body) => { const r = await fetch(url + p, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const send = async action => { const r = await post('/api/action?shop=el-rincon', action); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  const pending = async () => (await (await fetch(`${url}/api/hub/info`)).json()).printer.pendientes.map(p => p.what);
  shop.saveHardware([{ id: 'cash', enabled: true, connection: 'network', address: '127.0.0.1', port: '9100', codepage: 'cp858', width: 48, drawer: true }]);
  const screen = new WebSocket(`${url.replace('http', 'ws')}/api/realtime?shop=el-rincon`), seen = []; screen.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.type === 'impresora') seen.push(m); }); await until(() => screen.readyState === 1);
  await send({ type: 'settings.update', patch: { instantPaymentAll: false } });
  const order = (id, tableId, source = 'staff') => ({ type: 'order.create', order: { id, tableId, source, status: 'preparing', total: 3, items: [{ itemId: 'x', name: 'Churros', qty: 3, lineTotal: 3 }] } });

  // Encendida: comanda del cliente y, si la cancela, el aviso a cocina
  await send(order('i-1', 'M1', 'qr')); assert.ok(await until(() => out.length === 1)); await send({ type: 'order.cancel', id: 'i-1' });
  assert.ok(await until(() => out.length === 2)); assert.match(out[1], /ANULADO[\s\S]*M1[\s\S]*NO PREPARAR[\s\S]*3x Churros/); assert.deepEqual(await pending(), []);

  on = false; await send(order('i-2', 'M2'));
  assert.ok(await until(() => seen.length === 1)); assert.match(seen[0].aviso, /Sin imprimir: comanda de M2/); assert.equal(seen[0].printer.pendientes.length, 1);
  await send({ type: 'order.pay', id: 'i-2', method: 'Efectivo' }); assert.ok(await until(() => seen.length === 3)); assert.match(seen[1].aviso, /cajón/);
  assert.deepEqual(await pending(), ['comanda de M2 (quizá a medias)', 'tique de M2 (quizá a medias)'], 'el cajón no se guarda para luego');
  let r = await post('/api/hub/print-again', {}); assert.equal(r.status, 502); assert.equal(r.body.printer.pendientes.length, 2, 'si sigue apagada no se pierde nada');
  on = true; const printedBefore = out.length; await Promise.all([post('/api/hub/print-again', {}), post('/api/hub/print-again', {})]);
  assert.equal(out.length, printedBefore + 2, 'dos aparatos a la vez no lo sacan repetido'); assert.match(out.at(-2), /MARCHAR YA/); assert.deepEqual(await pending(), []); assert.deepEqual(seen.at(-1).printer.pendientes, []);
  on = false; await send(order('i-3', 'M3')); assert.ok(await until(async () => (await pending()).length === 1)); r = await post('/api/hub/print-again', { descartar: true }); assert.equal(r.status, 200); assert.deepEqual(await pending(), []);
  screen.close(); shop.server.closeAllConnections(); shop.server.close();
}
// ── 10. La dirección para los móviles: con varias redes, la del router va la primera ──
{
  const all = ['172.17.0.1', '192.168.123.250', '192.168.1.26'];
  assert.deepEqual(await lanForPhones(all, '192.168.1.26'), ['192.168.1.26', '172.17.0.1', '192.168.123.250']);
  assert.deepEqual(await lanForPhones(all, ''), all, 'sin router se quedan como están');
  const main = await routeAddress(); assert.ok(main === '' || Object.values(os.networkInterfaces()).flat().some(i => i.address === main), main);
}
printer.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('local: sin internet, impresión, cajón, facturas y sincronización OK');
process.exit(0);
