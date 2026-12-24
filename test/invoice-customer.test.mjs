// Factura completa (F1) con datos del cliente: registro VERI*FACTU con
// destinatario, serie propia y tique impreso con los datos del cliente.
import { registroAltaXml } from '../src/aeat.js';
import { normalizeCustomer } from '../src/verifactu.js';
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
  assert.ok(normalizeCustomer({ name: 'Ana', address: 'C/ Mayor 1', nif: '12345678A' }).error, 'NIF con letra mal');
  assert.ok(normalizeCustomer({ name: 'Ana', nif: '12345678Z' }).error, 'sin dirección');
  assert.deepEqual(normalizeCustomer({ country: 'FR', idType: '03', nif: 'ab 123456', name: 'Jean', address: 'Paris' }).customer, { name: 'Jean', address: 'Paris', country: 'FR', idType: '03', id: 'AB123456' });
  await api('/api/hub/hardware', { method: 'PUT', body: JSON.stringify([{ id: 'cash', enabled: true, connection: 'network', address: '127.0.0.1', port: String(printer.address().port), protocol: 'escpos', codepage: 'cp858', width: 48 }]) });
  await act({ type: 'fiscal.update', patch: { enabled: true, nif: 'B12345674', legalName: 'El Rincón SL', tradeName: 'El Rincón', address: 'Plaza 1' } });
  await act({ type: 'table.item.add', tableId: 'B1', item: { itemId: 'tostada', name: 'Tostada con tomate', qty: 2, unitPrice: 2.2, lineTotal: 4.4, modifiers: [] } });
  let st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  const o = st.orders.find(x => x.tableId === 'B1');
  const bad = await api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify({ type: 'table.account.close', tableId: 'B1', orderIds: [o.id], method: 'Efectivo', customer: { nif: '12345678A', name: 'Ana', address: 'x' } }) });
  assert.equal(bad.status, 400, 'NIF del cliente mal: no se cobra');
  const res = await act({ type: 'table.account.close', tableId: 'B1', orderIds: [o.id], method: 'Tarjeta', customer: { nif: '12345678z', name: 'Ana García López', address: 'C/ Mayor 1, 10900 Arroyo de la Luz' } });
  st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  const inv = st.invoices[0];
  assert.equal(inv.tipo, 'F1'); assert.match(inv.numSerie, /^TF\d{4}-000001$/); assert.equal(inv.customer.nif, '12345678Z');
  const xml = registroAltaXml(inv, { producer: { name: 'P', nif: 'B12345674' }, installationId: '1' });
  assert.ok(xml.includes('<sum1:TipoFactura>F1</sum1:TipoFactura>') && xml.includes('<sum1:Destinatarios><sum1:IDDestinatario><sum1:NombreRazon>Ana García López</sum1:NombreRazon><sum1:NIF>12345678Z</sum1:NIF>'), 'XML con destinatario');
  assert.ok(xml.indexOf('Destinatarios') < xml.indexOf('<sum1:Desglose>'), 'Destinatarios antes de Desglose');
  await wait(1);
  const t = jobs.at(-1);
  for (const text of ['FACTURA', 'TF20', 'Cliente:', 'Ana Garc', 'NIF 12345678Z', 'C/ Mayor 1', 'VERI*FACTU']) assert.ok(t && t.includes(Buffer.from(text, 'latin1')) || t?.includes(Buffer.from(text)), `tique sin "${text}"`);
  assert.ok(!t.includes(Buffer.from('FACTURA SIMPLIFICADA')), 'no es simplificada');
  // Una simplificada después sigue su propia serie.
  await act({ type: 'table.item.add', tableId: 'B2', item: { itemId: 'tostada', name: 'Tostada con tomate', qty: 1, unitPrice: 2.2, lineTotal: 2.2, modifiers: [] } });
  st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  const o2 = st.orders.find(x => x.tableId === 'B2');
  await act({ type: 'table.account.close', tableId: 'B2', orderIds: [o2.id], method: 'Efectivo' });
  st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  assert.equal(st.invoices[0].tipo, 'F2'); assert.match(st.invoices[0].numSerie, /^T\d{4}-000001$/);
  assert.equal(st.invoices[0].verifactu.registroAnterior.numSerie, inv.numSerie, 'una sola cadena de huellas');
  // El cliente pide la factura después de pagar con tique: F3 sustituye a la F2.
  const f2 = st.invoices[0];
  const paidB2 = st.paid.find(p => p.tableId === 'B2');
  assert.equal(paidB2.invoice?.numSerie, f2.numSerie, 'el cobro guarda su tique');
  await wait(2); // el tique de B2 sale aparte: sin esperarlo, el recuento de abajo falla a veces
  const n = jobs.length;
  await act({ type: 'invoice.fromPaid', paidId: paidB2.id, customer: { nif: 'B12345674', name: 'Empresa Cliente SL', address: 'C/ Real 2, Cáceres' } });
  st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  const f3 = st.invoices[0];
  assert.equal(f3.tipo, 'F3'); assert.match(f3.numSerie, /^TF\d{4}-000002$/);
  assert.equal(f3.importeTotal, f2.importeTotal);
  assert.deepEqual(f3.replaces, [{ numSerie: f2.numSerie, fecha: f2.fecha }]);
  assert.equal(f3.verifactu.registroAnterior.numSerie, f2.numSerie);
  const xml3 = registroAltaXml(f3, { producer: { name: 'P', nif: 'B12345674' }, installationId: '1' });
  assert.ok(xml3.includes(`<sum1:TipoFactura>F3</sum1:TipoFactura><sum1:FacturasSustituidas><sum1:IDFacturaSustituida><sum1:IDEmisorFactura>B12345674</sum1:IDEmisorFactura><sum1:NumSerieFactura>${f2.numSerie}</sum1:NumSerieFactura><sum1:FechaExpedicionFactura>${f2.fecha}</sum1:FechaExpedicionFactura></sum1:IDFacturaSustituida></sum1:FacturasSustituidas>`), xml3);
  await wait(n + 1);
  assert.ok(jobs.at(-1).includes(Buffer.from('Sustituye a la factura')), 'el tique indica la sustitución');
  const again = await api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify({ type: 'invoice.fromPaid', paidId: paidB2.id, customer: { nif: 'B12345674', name: 'X', address: 'Y' } }) });
  assert.equal(again.status, 400, 'no se factura dos veces');
  // Cobro sin tique (facturación desactivada entonces): factura completa F1 con sus productos.
  await act({ type: 'fiscal.update', patch: { enabled: false } });
  await act({ type: 'table.item.add', tableId: 'B3', item: { itemId: 'tostada', name: 'Tostada con tomate', qty: 3, unitPrice: 2.2, lineTotal: 6.6, modifiers: [] } });
  st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  await act({ type: 'table.account.close', tableId: 'B3', orderIds: [st.orders.find(x => x.tableId === 'B3').id], method: 'Tarjeta' });
  await act({ type: 'fiscal.update', patch: { enabled: true } });
  st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  const paidB3 = st.paid.find(p => p.tableId === 'B3');
  assert.equal(paidB3.invoice, undefined);
  await act({ type: 'invoice.fromPaid', paidId: paidB3.id, customer: { nif: '12345678Z', name: 'Ana', address: 'C/ Mayor 1' } });
  st = await (await api('/api/state?shop=el-rincon')).json(); st = st.state || st;
  assert.equal(st.invoices[0].tipo, 'F1'); assert.equal(st.invoices[0].importeTotal, 6.6);
  assert.equal(st.invoices[0].lines[0].name, 'Tostada con tomate');
  console.log('factura completa F1 con datos del cliente, VERI*FACTU e impresa, sin internet OK');
  console.log('factura de un cobro ya hecho: F3 sustituye al tique, o F1 si no hubo tique OK');
} finally { srv.kill(); printer.close(); fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(0);
