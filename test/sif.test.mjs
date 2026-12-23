// Modalidad sin remisión (no VERI*FACTU): QR de ValidarQRNoVerifactu, tique sin
// la leyenda VERI*FACTU, nada en la cola de la AEAT, registros y eventos
// firmados (XAdES) con el certificado del restaurante y exportables.
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readPfx, signEnveloped } from '../bridge/xades.mjs';
import { modeChangeProblem, createEvent, verifyEventChain, huellaEventoInput } from '../src/sif.js';
import { SYSTEM_INFO } from '../src/verifactu.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kzsif-'));
// Certificado de prueba (como el de un restaurante): .p12 con cifrado moderno y antiguo (RC2).
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '2', '-subj', '/C=ES/O=Prueba SL/CN=Restaurante Prueba'], { stdio: 'ignore' });
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', path.join(dir, 'k.pem'), '-in', path.join(dir, 'c.pem'), '-out', path.join(dir, 'cert.p12'), '-passout', 'pass:clave'], { stdio: 'ignore' });
} catch (_) { console.log('sif: sin openssl, prueba omitida'); process.exit(0); }
let legacy = true;
try { execFileSync('openssl', ['pkcs12', '-export', '-legacy', '-inkey', path.join(dir, 'k.pem'), '-in', path.join(dir, 'c.pem'), '-out', path.join(dir, 'legacy.p12'), '-passout', 'pass:clave'], { stdio: 'ignore' }); } catch (_) { legacy = false; }

// 1) Lector de .pfx y firma
for (const f of ['cert.p12', ...(legacy ? ['legacy.p12'] : [])]) {
  const m = readPfx(fs.readFileSync(path.join(dir, f)), 'clave');
  assert.equal(m.key.asymmetricKeyType, 'rsa', f);
}
assert.throws(() => readPfx(fs.readFileSync(path.join(dir, 'cert.p12')), 'mala'), /contraseña/);
const signed = signEnveloped('<a:R xmlns:a="urn:x"><a:v>1 &amp; 2</a:v></a:R>', readPfx(fs.readFileSync(path.join(dir, 'cert.p12')), 'clave'));
assert.ok(/^<a:R xmlns:a="urn:x"><a:v>1 &amp; 2<\/a:v><ds:Signature .*<\/ds:Signature><\/a:R>$/.test(signed), 'firma enveloped al final de la raíz');
let xmlsec = false; try { execFileSync('xmlsec1', ['--version'], { stdio: 'ignore' }); xmlsec = true; } catch (_) {}
const verifySig = xml => { if (!xmlsec) return; const f = path.join(dir, `v${Math.random()}.xml`); fs.writeFileSync(f, xml); execFileSync('xmlsec1', ['--verify', '--id-attr:Id', 'SignedProperties', '--trusted-pem', path.join(dir, 'c.pem'), f], { stdio: 'ignore' }); };
verifySig(signed);

// 2) Regla del año natural y cadena de eventos
const now = Date.UTC(2026, 11, 23, 10);
assert.match(modeChangeProblem({ from: 'verifactu', to: 'noverifactu', verifactuYear: 2026, now }), /1 de enero de 2027/);
assert.equal(modeChangeProblem({ from: 'verifactu', to: 'noverifactu', verifactuYear: 2025, now }), '');
assert.equal(modeChangeProblem({ from: 'noverifactu', to: 'verifactu', verifactuYear: 2026, now }), '');
const base = { now, obligado: { nif: 'B12345674', legalName: 'X' }, producer: { nif: 'B12345674', name: 'P' }, sistema: SYSTEM_INFO, installationId: 'I1' };
const e1 = createEvent({ ...base, tipo: '01', seq: 1 }), e2 = createEvent({ ...base, tipo: '10', seq: 2, prev: e1 });
assert.ok(huellaEventoInput(e2).startsWith('NIF=B12345674&ID=&IdSistemaInformatico=KH&') && huellaEventoInput(e2).includes(`&HuellaEvento=${e1.huella}&`));
assert.deepEqual(verifyEventChain([e1, e2]), { ok: true, count: 2 });
assert.equal(verifyEventChain([e1, { ...e2, tipo: '09' }]).ok, false);

// 3) De extremo a extremo en Kouzina Local
const jobs = [];
const printer = net.createServer(s => { const c = []; s.on('data', d => c.push(d)); s.on('end', () => jobs.push(Buffer.concat(c))); });
await new Promise(r => printer.listen(0, '127.0.0.1', r));
const port = 9400 + Math.floor(Math.random() * 400);
fs.writeFileSync(path.join(dir, 'bridge.json'), JSON.stringify({ token: 'tokendeprueba123', aeat: { pfxPath: path.join(dir, 'cert.p12'), passphrase: 'clave' }, producer: { nif: 'B12345674', name: 'QuAI Labs' } }));
const env = { ...process.env, KOUZINA_BRIDGE_CONFIG: path.join(dir, 'bridge.json'), KOUZINA_DATA_DIR: path.join(dir, 'data'), KOUZINA_BRIDGE_HOST: '127.0.0.1', KOUZINA_BRIDGE_PORT: String(port), KOUZINA_CLOUD_URL: '' };
const srv = spawn('node', ['bridge/kouzina-local.mjs'], { env, stdio: 'ignore' });
const api = (p, o = {}) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { 'content-type': 'application/json' }, ...o });
for (let i = 0; i < 50; i++) { try { await api('/api/state?shop=el-rincon'); break; } catch (_) { await new Promise(r => setTimeout(r, 100)); } }
const act = async a => { const r = await api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify(a) }); assert.equal(r.status, 200, JSON.stringify(await r.clone().json())); return r.json(); };
const state = async () => { const s = await (await api('/api/state?shop=el-rincon')).json(); return s.state || s; };
try {
  await api('/api/hub/hardware', { method: 'PUT', body: JSON.stringify([{ id: 'cash', enabled: true, connection: 'network', address: '127.0.0.1', port: String(printer.address().port), protocol: 'escpos', codepage: 'cp858', width: 48 }]) });
  await act({ type: 'fiscal.update', patch: { enabled: true, mode: 'noverifactu', nif: 'B12345674', legalName: 'El Rincón SL', tradeName: 'El Rincón', address: 'Plaza 1' } });
  await act({ type: 'table.item.add', tableId: 'B1', item: { itemId: 'tostada', name: 'Tostada', qty: 1, unitPrice: 3, lineTotal: 3, modifiers: [] } });
  let st = await state();
  const o = st.orders.find(x => x.tableId === 'B1');
  await act({ type: 'table.account.close', tableId: 'B1', orderIds: [o.id], method: 'Tarjeta' });
  for (let i = 0; i < 40 && !jobs.length; i++) await new Promise(r => setTimeout(r, 100));
  st = await state();
  const inv = st.invoices[0];
  assert.equal(inv.verifactu.modo, 'noverifactu');
  assert.match(inv.verifactu.qr, /ValidarQRNoVerifactu\?nif=B12345674/);
  assert.equal(st.vfQueue.length, 0, 'nada para enviar a la AEAT');
  assert.equal(inv.verifactu.estado, 'firmado', JSON.stringify(st.sif));
  assert.equal(st.sif.queue.length, 0); assert.ok(st.sif.seq >= 1, 'evento 01 de inicio');
  const ticket = jobs[0].toString('latin1');
  assert.ok(!/VERI\*FACTU|verificable/i.test(ticket), 'sin la leyenda');
  // Exportación: registros firmados que verifican
  const reg = await (await api('/api/sif/export?type=registros&shop=el-rincon')).text();
  const one = reg.match(/<sum1:RegistroAlta [\s\S]*?<\/sum1:RegistroAlta>/)[0];
  assert.ok(one.includes('<ds:Signature') && one.includes('urn:oid:2.16.724.1.3.1.1.2.1.9'));
  verifySig(one);
  const evs = await (await api('/api/sif/events?shop=el-rincon')).json();
  assert.ok(evs.chain.ok && evs.events.some(e => e.tipo === '01') && evs.events.some(e => e.tipo === '08'), 'eventos 01 y 08');
  verifySig(evs.events.find(e => e.tipo === '01').firmado);
  // Volver a VERI*FACTU y luego intentar regresar el mismo año: no se deja
  await act({ type: 'fiscal.update', patch: { mode: 'verifactu' } });
  await act({ type: 'table.item.add', tableId: 'B2', item: { itemId: 'tostada', name: 'Tostada', qty: 1, unitPrice: 3, lineTotal: 3, modifiers: [] } });
  st = await state();
  await act({ type: 'table.account.close', tableId: 'B2', orderIds: [st.orders.find(x => x.tableId === 'B2').id], method: 'Tarjeta' });
  const back = await api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify({ type: 'fiscal.update', patch: { mode: 'noverifactu' } }) });
  assert.equal(back.status, 400);
  assert.match((await back.json()).error, /1 de enero/);
  console.log(`sif: sin remisión, firma XAdES${xmlsec ? ' (verificada con xmlsec1)' : ''}, eventos y regla del año natural OK`);
} finally { srv.kill(); printer.close(); }
process.exit(0);
