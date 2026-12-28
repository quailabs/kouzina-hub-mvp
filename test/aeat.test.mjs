// node test/aeat.test.mjs — remisión a la AEAT con un servicio SOAP simulado.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { buildSubmission, parseResponse, lineStatus } from '../src/aeat.js';
import { RestaurantRoom } from '../src/worker.js';

const respuesta = (lines, { estado = 'Correcto', wait = 60 } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body>
<tikR:RespuestaRegFactuSistemaFacturacion xmlns:tikR="r" xmlns:tik="i">
<tikR:CSV>A-ABCDEFGHIJ1234</tikR:CSV><tikR:DatosPresentacion><tik:NIFPresentador>B99999997</tik:NIFPresentador></tikR:DatosPresentacion>
<tikR:TiempoEsperaEnvio>${wait}</tikR:TiempoEsperaEnvio><tikR:EstadoEnvio>${estado}</tikR:EstadoEnvio>
${lines.map(([num, st, code = '', desc = '']) => `<tikR:RespuestaLinea><tikR:IDFactura><tik:IDEmisorFactura>B12345674</tik:IDEmisorFactura><tik:NumSerieFactura>${num}</tik:NumSerieFactura><tik:FechaExpedicionFactura>12-12-2026</tik:FechaExpedicionFactura></tikR:IDFactura><tikR:Operacion><tik:TipoOperacion>Alta</tik:TipoOperacion></tikR:Operacion><tikR:EstadoRegistro>${st}</tikR:EstadoRegistro>${code ? `<tikR:CodigoErrorRegistro>${code}</tikR:CodigoErrorRegistro><tikR:DescripcionErrorRegistro>${desc}</tikR:DescripcionErrorRegistro>` : ''}</tikR:RespuestaLinea>`).join('')}
</tikR:RespuestaRegFactuSistemaFacturacion></env:Body></env:Envelope>`;
const fault = (code, msg) => `<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body><env:Fault><faultcode>env:${code}</faultcode><faultstring>${msg}</faultstring></env:Fault></env:Body></env:Envelope>`;

// Parser
const parsed = parseResponse(respuesta([['T2026-000001', 'Correcto'], ['T2026-000002', 'Incorrecto', '1100', 'Valor no permitido']], { estado:'ParcialmenteCorrecto', wait:30 }));
assert.equal(parsed.csv, 'A-ABCDEFGHIJ1234'); assert.equal(parsed.waitSeconds, 30); assert.equal(parsed.lines.length, 2);
assert.equal(lineStatus(parsed.lines[0]), 'aceptado'); assert.equal(lineStatus(parsed.lines[1]), 'rechazado'); assert.equal(parsed.lines[1].codigo, '1100');
assert.deepEqual(parseResponse(fault('Server', 'Ocupado')).retry, true);
assert.deepEqual(parseResponse(fault('Client', 'Esquema')).retry, false);

// Durable Object con almacenamiento, alarma y AEAT simulados
const store = new Map(); let alarmAt = null;
const ctx = { id:{ toString:() => 'abcdef0123456789abcdef' },
  storage:{ get:async k => Array.isArray(k) ? new Map(k.filter(x => store.has(x)).map(x => [x, structuredClone(store.get(x))])) : structuredClone(store.get(k)),
    put:async (k, v) => { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) store.set(a, structuredClone(b)); else store.set(k, structuredClone(v)); },
    list:async ({ prefix }) => new Map([...store].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
    getAlarm:async () => alarmAt, setAlarm:async t => { alarmAt = t; } },
  blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} };
const sent = []; let reply = null;
const env = { KOUZINA_PRODUCER_NIF:'B99999997', KOUZINA_PRODUCER_NAME:'QuAI Labs SL', AEAT_CERT:{ fetch:async (url, init) => { sent.push({ url, body:init.body }); if (reply instanceof Error) throw reply; return new Response(reply, { status:200 }); } } };
const room = new RestaurantRoom(ctx, env); await room.ready;
const call = async (path, body) => { const r = await room.fetch(new Request(`https://x${path}`, body ? { method:'POST', body:JSON.stringify(body) } : {})); return r.json(); };
await call('/api/action', { type:'fiscal.update', patch:{ enabled:true, nif:'B12345674', legalName:'El Rincón & Cía SL', tradeName:'El Rincón' } });
const year = new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/Madrid', year:'numeric' }).format(new Date());
for (const [id, total] of [['o1', 3], ['o2', 12.5]]) {
  await call('/api/action', { type:'order.create', order:{ id, tableId:'B1', total, source:'staff', items:[{ itemId:'cafe', name:'Café <doble>', qty:1, lineTotal:total }] } });
  await call('/api/action', { type:'order.pay', id, method:'Efectivo' });
}
const n1 = `T${year}-000001`, n2 = `T${year}-000002`;
assert.deepEqual(room.state.vfQueue, [n1, n2]);
assert.ok(alarmAt !== null, 'se programa la alarma');

// XML bien formado y con los datos clave
const xml = buildSubmission([store.get(`inv:${n1}`), store.get(`inv:${n2}`)], { obligado:room.state.fiscal, producer:{ nif:'B99999997', name:'QuAI Labs SL' }, installationId:'KH-1' });
execFileSync('python3', ['-c', 'import sys,xml.dom.minidom as m; m.parseString(sys.stdin.buffer.read())'], { input:xml });
assert.match(xml, /<sum1:PrimerRegistro>S<\/sum1:PrimerRegistro>/);
assert.match(xml, new RegExp(`<sum1:RegistroAnterior>.*<sum1:NumSerieFactura>${n1}</sum1:NumSerieFactura>`));
assert.match(xml, /El Rincón &amp; Cía SL/);
assert.match(xml, /<sum1:TipoFactura>F2<\/sum1:TipoFactura>/);
assert.match(xml, /<sum1:TipoImpositivo>10.00<\/sum1:TipoImpositivo><sum1:BaseImponibleOimporteNoSujeto>2.73<\/sum1:BaseImponibleOimporteNoSujeto><sum1:CuotaRepercutida>0.27<\/sum1:CuotaRepercutida>/);

// 1) Error de red → sigue en cola y reintenta más tarde
reply = new Error('connect ETIMEDOUT');
alarmAt = null; await room.alarm();
assert.deepEqual(room.state.vfQueue, [n1, n2]); assert.match(room.state.vfFlow.lastError, /RED/); assert.ok(alarmAt > Date.now());
assert.match(sent[0].url, /prewww1\.aeat\.es/);

// 2) Respuesta parcialmente correcta
reply = respuesta([[n1, 'Correcto'], [n2, 'Incorrecto', '1100', 'Valor no permitido']], { estado:'ParcialmenteCorrecto', wait:30 });
room.state.vfFlow.nextAt = 0; alarmAt = null; await room.alarm();
assert.deepEqual(room.state.vfQueue, []);
assert.equal(store.get(`inv:${n1}`).verifactu.estado, 'aceptado'); assert.equal(store.get(`inv:${n1}`).verifactu.csv, 'A-ABCDEFGHIJ1234');
assert.equal(store.get(`inv:${n2}`).verifactu.estado, 'rechazado'); assert.equal(store.get(`inv:${n2}`).verifactu.codigoError, '1100');
assert.equal(room.state.vfFlow.waitSeconds, 30);
assert.equal(room.state.invoices.find(i => i.numSerie === n1).verifactu.estado, 'aceptado');

// 3) Fallo de mensaje (env:Client) → pausa sin bucle; flush lo reanuda tras el tiempo de espera
await call('/api/action', { type:'order.create', order:{ id:'o3', tableId:'B1', total:2, source:'staff', items:[{ itemId:'cafe', name:'Café', qty:1, lineTotal:2 }] } });
await call('/api/action', { type:'order.pay', id:'o3', method:'Efectivo' });
reply = fault('Client', 'Error de esquema'); room.state.vfFlow.nextAt = 0; alarmAt = null; await room.alarm();
assert.equal(room.state.vfFlow.paused, true); assert.equal(room.state.vfQueue.length, 1);
const calls = sent.length; alarmAt = null; await room.alarm(); assert.equal(sent.length, calls, 'en pausa no reenvía');
reply = respuesta([[`T${year}-000003`, 'Correcto']]); room.state.vfFlow.nextAt = 0;
const flushed = await call('/api/verifactu/flush', {});
assert.equal(flushed.ok, true); assert.equal(room.state.vfQueue.length, 0);

// 4) Sin certificado no intenta enviar y lo explica
const room2 = new RestaurantRoom({ ...ctx, storage:{ ...ctx.storage } }, {}); await room2.ready;
room2.state.vfQueue = ['X']; const r = await room2.submitPending();
assert.match(r.error, /Certificado/);

// 5) Y no lo repite sin parar: cada aviso repinta todas las pantallas del local y dejaban de responder
const rings = async (target, minutes) => { let n = 0; const end = Date.now() + minutes * 60000, real = Date.now; try { while (alarmAt !== null && alarmAt <= end && n < 50) { const at = alarmAt; alarmAt = null; Date.now = () => Math.max(at, real()); n++; await target.alarm(); } } finally { Date.now = real; } return n; };
let told = 0; const room3 = new RestaurantRoom(ctx, {}); await room3.ready;
room3.broadcast = () => { told++; }; room3.state.vfQueue = ['X']; room3.state.vfFlow = { waitSeconds:60, nextAt:0, lastSentAt:0, lastError:'', paused:false, attempts:0 }; alarmAt = null;
await room3.scheduleSubmission(); assert.ok(alarmAt <= Date.now() + 50, 'lo mira enseguida, para poder explicarlo');
assert.equal(await rings(room3, 0), 1); assert.match(room3.state.vfFlow.lastError, /Certificado/); assert.ok(alarmAt > Date.now() + 9 * 60000);
assert.equal(await rings(room3, 60), 6, 'una vez cada diez minutos'); assert.equal(told, 1, 'solo avisa la primera vez');
// En cuanto se pone el certificado, se envía sin esperar.
room3.env = env; room3.state.vfFlow.nextAt = 0; await room3.scheduleSubmission(); assert.ok(alarmAt <= Date.now() + 50);

// 6) Con más de 1000 registros en cola y sin internet, también espera entre intentos
reply = new Error('connect ETIMEDOUT'); room3.state.vfQueue = Array.from({ length:1200 }, () => n1); room3.state.vfFlow.attempts = 0;
const before = sent.length; assert.equal(await rings(room3, 0), 1); assert.equal(sent.length, before + 1); assert.ok(alarmAt > Date.now() + 50000);

console.log('aeat: todas las pruebas OK');
