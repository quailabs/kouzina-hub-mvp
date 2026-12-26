// Una sola impresora (solo Cocina configurada) imprime la comanda y, al cobrar,
// el tique de caja con tabla de productos, IVA, total y logo, sin internet.
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kzrc-'));
const jobs = [];
const printer = net.createServer(s => { const c = []; s.on('data', d => c.push(d)); s.on('end', () => jobs.push(Buffer.concat(c))); });
await new Promise(r => printer.listen(0, '127.0.0.1', r));
const port = 9400 + Math.floor(Math.random() * 400);
const env = { ...process.env, KOUZINA_BRIDGE_CONFIG: path.join(dir, 'bridge.json'), KOUZINA_DATA_DIR: path.join(dir, 'data'), KOUZINA_BRIDGE_HOST: '127.0.0.1', KOUZINA_BRIDGE_PORT: String(port), KOUZINA_CLOUD_URL: '' };
const srv = spawn('node', ['bridge/kouzina-local.mjs'], { env, stdio: 'ignore' });
const api = (p, o = {}) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { 'content-type': 'application/json' }, ...o });
for (let i = 0; i < 50; i++) { try { await api('/api/state?shop=el-rincon'); break; } catch (_) { await new Promise(r => setTimeout(r, 100)); } }
const wait = async n => { for (let i = 0; i < 40 && jobs.length < n; i++) await new Promise(r => setTimeout(r, 100)); };
const act = async a => { const r = await api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify(a) }); assert.equal(r.status, 200, JSON.stringify(await r.clone().json())); return r.json(); };
try {
  const logo = { width: 16, height: 2, data: Buffer.from([0xff, 0xff, 0xf0, 0x0f]).toString('base64') };
  let r = await api('/api/hub/hardware', { method: 'PUT', body: JSON.stringify([
    { id: 'kitchen', enabled: true, connection: 'network', address: '127.0.0.1', port: String(printer.address().port), protocol: 'escpos', codepage: 'cp858', width: 48 },
    { id: 'cash', enabled: false, logo, receiptOnPay: true }
  ]) });
  assert.equal(r.status, 200);
  await act({ type: 'settings.update', patch: { instantPaymentAll: false } });
  await act({ type: 'table.item.add', tableId: 'M2', item: { itemId: 'ensalada', name: 'Ensalada de la casa', qty: 2, unitPrice: 7, lineTotal: 14, modifiers: [] } });
  const state = await (await api('/api/state?shop=el-rincon')).json();
  const order = (state.state || state).orders.find(o => o.tableId === 'M2');
  await act({ type: 'order.status', id: order.id });
  await wait(1);
  assert.equal(jobs.length, 1, 'comanda impresa');
  assert.ok(jobs[0].includes(Buffer.from('MARCHAR YA')) && jobs[0].includes(Buffer.from('2x Ensalada de la casa')) && jobs[0].includes(Buffer.from('Terraza')), 'comanda con zona, mesa y productos');
  await act({ type: 'table.account.close', tableId: 'M2', orderIds: [order.id], method: 'Efectivo' });
  await wait(2);
  assert.equal(jobs.length, 2, 'tique de caja impreso por la única impresora');
  const t = jobs[1];
  for (const text of ['Producto', 'Importe', 'Ensalada de la casa', '7,00', '14,00', 'Base imp.', '10,00 %', 'Total base', 'Mesa: M2', 'Pago: Efectivo', 'Gracias, vuelvan pronto']) assert.ok(t.includes(Buffer.from(text)), `falta "${text}"`);
  assert.ok(t.includes(Buffer.from([0x1b, 0x40, 0x1c, 0x2e])), 'desactiva el modo chino (FS .) para que las tildes salgan bien');
  assert.ok(t.includes(Buffer.from([0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0])), 'logo en mapa de bits');
  // Con el tique desactivado en Caja, cobrar no imprime nada.
  await api('/api/hub/hardware', { method: 'PUT', body: JSON.stringify([
    { id: 'kitchen', enabled: true, connection: 'network', address: '127.0.0.1', port: String(printer.address().port), protocol: 'escpos', codepage: 'cp858', width: 48 },
    { id: 'cash', enabled: false, receiptOnPay: false }
  ]) });
  await act({ type: 'table.item.add', tableId: 'B1', item: { itemId: 'tostada', name: 'Tostada con tomate', qty: 1, unitPrice: 2.2, lineTotal: 2.2, modifiers: [] } });
  const s2 = await (await api('/api/state?shop=el-rincon')).json();
  const o2 = (s2.state || s2).orders.find(o => o.tableId === 'B1');
  await act({ type: 'table.account.close', tableId: 'B1', orderIds: [o2.id], method: 'Tarjeta' });
  await new Promise(r => setTimeout(r, 600));
  assert.equal(jobs.length, 2, 'sin tique si está desactivado');
  // El corte de caja se imprime al hacerlo; el cajón se abre al meter o sacar dinero y para contar.
  const { caja } = await (await api('/api/caja')).json();
  await act({ type: 'cash.close', n: caja.n, esperado: caja.efectivo.esperado, contado: caja.efectivo.esperado + 2, por: 'Ana' });
  await wait(3);
  for (const text of ['CORTE DE CAJA N', 'Hecho por: Ana', 'Debe haber', 'Descuadre (sobra)', '+2,00', 'Total: 16,20']) assert.ok(jobs[2]?.includes(Buffer.from(text)), `corte: falta "${text}"`);
  await api('/api/hub/hardware', { method: 'PUT', body: JSON.stringify([{ id: 'cash', enabled: true, connection: 'network', address: '127.0.0.1', port: String(printer.address().port), protocol: 'escpos', codepage: 'cp858', width: 48, drawer: true }]) });
  const kick = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);
  await act({ type: 'cash.move', tipo: 'salida', importe: 5, concepto: 'Hielo' }); await wait(4); assert.ok(jobs[3]?.includes(kick), 'salida de dinero: abre el cajón');
  await act({ type: 'cash.drawer' }); await wait(5); assert.ok(jobs[4]?.includes(kick), 'contar la caja: abre el cajón');
  await act({ type: 'cash.float', importe: 100 }); await new Promise(r => setTimeout(r, 400)); assert.equal(jobs.length, 5, 'el fondo no abre nada');
  console.log('tique de caja: una impresora para comandas y cobros y corte de caja, con logo e IVA, sin internet OK');
} finally { srv.kill(); printer.close(); fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(0);
