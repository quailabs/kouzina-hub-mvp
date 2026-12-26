// node test/verifactu.test.mjs — sin dependencias ni Cloudflare.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { sha256Hex, huellaAlta, fechaHoraHuso, fechaExpedicion, qrUrl, vatBreakdown, buildInvoiceLines, verifyChain } from '../src/verifactu.js';

// SHA-256 propio = Node
for (const s of ['', 'abc', 'Añadir café €'.repeat(30)]) assert.equal(sha256Hex(s), crypto.createHash('sha256').update(s).digest('hex').toUpperCase());

// Ejemplo del documento técnico de huella de la AEAT (primer registro, sin huella anterior).
assert.equal(huellaAlta({ nif:'89890001K', numSerie:'12345678/G33', fecha:'01-01-2024', tipo:'F1', cuotaTotal:'12.35', importeTotal:'123.45', huellaAnterior:'', fechaHoraHuso:'2024-01-01T19:20:30+01:00' }),
  '3C464DAF61ACB827C65FDA19F352A4E3BDC2C640E9E9FC4CC058073F38F12F60');

// Hora peninsular con cambio de horario
assert.equal(fechaHoraHuso(Date.UTC(2026,6,1,10,0,0)), '2026-07-01T12:00:00+02:00');
assert.equal(fechaHoraHuso(Date.UTC(2026,11,12,23,30,0)), '2026-12-13T00:30:00+01:00');
assert.equal(fechaExpedicion(Date.UTC(2026,11,12,23,30,0)), '13-12-2026');

assert.equal(qrUrl({ nif:'B12345674', numSerie:'T2026-000001', fecha:'12-12-2026', importeTotal:'12.50', entorno:'produccion' }),
  'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345674&numserie=T2026-000001&fecha=12-12-2026&importe=12.50');

// Desglose: cuadra al céntimo con IVA incluido y tipos mixtos
const lines = buildInvoiceLines([{ items:[{ itemId:'a', name:'Menú', qty:1, lineTotal:13.5 }, { itemId:'b', name:'Vino', qty:1, lineTotal:3.33 }] }], 15.15, id => id === 'b' ? 21 : 10);
assert.equal(lines.reduce((s,l)=>s+l.total,0).toFixed(2), '15.15');
const d = vatBreakdown(lines);
assert.equal(d.reduce((s,x)=>s+x.total,0).toFixed(2), '15.15');
for (const x of d) assert.equal((x.base + x.cuota).toFixed(2), x.total.toFixed(2));

// Durable Object real con almacenamiento simulado
const store = new Map();
const ctx = { storage:{ get:async k=>structuredClone(store.get(k)), put:async (k,v)=>{ if (typeof k==='object') for (const [a,b] of Object.entries(k)) store.set(a,structuredClone(b)); else store.set(k,structuredClone(v)); }, list:async ({prefix})=>new Map([...store].filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k,structuredClone(v)])), getAlarm:async()=>null, setAlarm:async()=>{} },
  blockConcurrencyWhile:fn=>fn(), getWebSockets:()=>[], acceptWebSocket(){} };
const { RestaurantRoom } = await import('../src/worker.js');
const room = new RestaurantRoom(ctx); await room.ready;
const call = async (path, body) => { const r = await room.fetch(new Request(`https://x${path}`, body ? { method:'POST', body:JSON.stringify(body) } : {})); return { status:r.status, body:await r.json() }; };
const order = (id, total, tableId='B1') => ({ type:'order.create', order:{ id, tableId, total, source:'staff', items:[{ itemId:'cafe', name:'Café', qty:2, lineTotal:total }] } });

// Sin activar: cobra sin facturar (comportamiento anterior)
await call('/api/action', order('o0', 3));
assert.equal((await call('/api/action', { type:'order.pay', id:'o0', method:'Efectivo' })).status, 200);
assert.deepEqual([...store.keys()].filter(k => /^(inv|evt):/.test(k)), [], 'sin facturas ni eventos');

// Activar con datos incompletos se rechaza
assert.equal((await call('/api/action', { type:'fiscal.update', patch:{ enabled:true, nif:'X' } })).status, 400);
assert.equal((await call('/api/action', { type:'fiscal.update', patch:{ enabled:true, nif:'B12345674', legalName:'El Rincón SL', tradeName:'El Rincón' } })).status, 200);

await call('/api/action', order('o1', 3));
const r1 = await call('/api/action', { type:'order.pay', id:'o1', method:'Efectivo' });
assert.deepEqual(r1.body.invoices, [`T${new Date().getFullYear()}-000001`]);
await call('/api/action', order('o2', 7.5, 'B2')); await call('/api/action', order('o3', 2.5, 'B2'));
const r2 = await call('/api/action', { type:'table.account.close', tableId:'B2', orderIds:['o2','o3'], discountPercent:10, method:'Tarjeta · TPV externo' });
assert.equal(r2.status, 200);
// pago dividido: factura al completar
await call('/api/action', order('o4', 10, 'B3'));
const p1 = await call('/api/action', { type:'order.pay.partial', id:'o4', amount:5, method:'Efectivo', splitCount:2 });
assert.equal(p1.body.invoices.length, 0);
const p2 = await call('/api/action', { type:'order.pay.partial', id:'o4', amount:5, method:'Tarjeta · TPV externo', splitCount:2 });
assert.equal(p2.body.invoices.length, 1);

const { body:{ invoices } } = await call('/api/invoices');
assert.equal(invoices.length, 3);
assert.equal(invoices[1].importeTotal, 9);           // 10 € con 10 % de descuento
assert.equal(invoices[2].importeTotal, 10);
assert.equal(invoices[2].method, 'Mixto');
assert.equal(invoices[1].verifactu.registroAnterior.huella, invoices[0].verifactu.huella);
assert.deepEqual((await call('/api/verifactu/verify')).body, { ok:true, count:3 });

// Manipular una factura rompe la cadena
const tampered = structuredClone(invoices); tampered[1].importeTotal = 1;
assert.equal(verifyChain(tampered).ok, false);

// NIF bloqueado tras emitir
assert.equal((await call('/api/action', { type:'fiscal.update', patch:{ nif:'B87654323' } })).status, 400);
// Una acción rechazada no deja estado a medias
const before = JSON.stringify(room.state.orders);
assert.equal((await call('/api/action', { type:'order.pay', id:'no-existe', method:'Efectivo' })).status, 400);
assert.equal(JSON.stringify(room.state.orders), before);

console.log('verifactu: todas las pruebas OK');

// Letra de control del NIF (DNI, NIE y entidades)
{
  const { nifValid } = await import('../src/verifactu.js');
  for (const ok of ['60449123V', 'X1234567L', 'A58818501', 'Q2826000H', 'B12345674']) assert.equal(nifValid(ok), true, ok);
  for (const bad of ['60449123A', 'B12345678', 'X1234567A', '123', '']) assert.equal(nifValid(bad), false, bad);
  console.log('verifactu: letra del NIF OK');
}
