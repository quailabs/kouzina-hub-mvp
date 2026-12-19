// node test/purchasing.test.mjs — márgenes, alertas de precio, pedidos, albarán y asistente (modelo simulado).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import worker, { RestaurantRoom } from '../src/worker.js';
import { dishMargins, priceChanges, reorderSuggestions, compareDelivery, claimMessage } from '../src/purchasing.js';
import { runTool, assistantReply, handleWhatsApp, SYSTEM_PROMPT } from '../src/assistant.js';

const store = new Map();
const ctx = { id:{ toString:() => 'r1' }, storage:{ get:async k => structuredClone(store.get(k)), put:async (k, v) => { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) store.set(a, structuredClone(b)); else store.set(k, structuredClone(v)); }, list:async () => new Map(), getAlarm:async () => null, setAlarm:async () => {} }, blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} };
const room = new RestaurantRoom(ctx, {}); await room.ready;
const act = async a => { const r = await room.fetch(new Request('https://x/api/action', { method:'POST', body:JSON.stringify(a) })); const d = await r.json(); if (!r.ok) throw new Error(d.error); return d.state; };

// Inventario con costes y receta de la tostada: 100 g pan (3 €/kg) + 50 g tomate (2 €/kg) + 10 ml aceite (8 €/L)
const inv = [
  { id:'pan', name:'Pan de payés', unit:'kg', quantity:2, costPerUnit:3, costUnit:'kg', supplier:'Panadería Sol', minStock:3 },
  { id:'tomate', name:'Tomate de colgar', unit:'kg', quantity:10, costPerUnit:2, costUnit:'kg', supplier:'Frutas Ana', avgWeeklyUse:14, deliveryDays:2, alertDays:1 },
  { id:'aceite', name:'Aceite de oliva virgen extra', unit:'l', quantity:5, costPerUnit:8, costUnit:'l', supplier:'Frutas Ana' }
];
await act({ type:'inventory.update', inventory:inv });
await act({ type:'recipes.update', recipes:[{ id:'r1', menuItemId:'tostada', name:'Tostada', servings:1, ingredients:[{ inventoryId:'pan', quantity:100, unit:'g' }, { inventoryId:'tomate', quantity:50, unit:'g' }, { inventoryId:'aceite', quantity:10, unit:'ml' }] }] });
let m = dishMargins(room.state).rows.find(r => r.id === 'tostada');
assert.equal(m.cost, 0.48); assert.equal(m.net, 2); assert.equal(m.foodCostPct, 24); assert.equal(m.status, 'ok'); // 2,20 € con IVA 10 % = 2 € netos
assert.equal(dishMargins(room.state).rows.find(r => r.id === 'cafe').status, 'sin-receta');

// Subida del tomate un 50 % → alerta y el margen se recalcula
await act({ type:'inventory.update', inventory:room.state.inventory.map(i => i.id === 'tomate' ? { ...i, costPerUnit:3 } : i) });
assert.equal(room.state.priceAlerts.length, 1); assert.equal(room.state.priceAlerts[0].pct, 50);
assert.equal(dishMargins(room.state).rows.find(r => r.id === 'tostada').cost, 0.53);
assert.deepEqual(priceChanges([{ id:'a', costPerUnit:1 }], [{ id:'a', costPerUnit:1.01 }]), []); // menos del 3 %: sin alerta

// Sugerencias de pedido: pan bajo mínimo (2 ≤ 3), tomate sin cobertura (10 kg < 14/7*3 = 6? no) 
const sug = reorderSuggestions(room.state);
assert.deepEqual(sug.map(g => g.supplier), ['Panadería Sol']); assert.equal(sug[0].lines[0].qty, 4);

// Proveedores y pedido
await act({ type:'suppliers.update', suppliers:[{ name:'Frutas Ana', phone:'+34 600 111 222', email:'pedidos@frutasana.es' }, { name:'Malo', email:'no-es-email' }] });
assert.equal(room.state.suppliers[0].phone, '+34600111222'); assert.equal(room.state.suppliers[1].email, '');
await act({ type:'purchase.create', order:{ id:'po1', supplier:'Frutas Ana', lines:[{ inventoryId:'tomate', name:'Tomate de colgar', qty:10, unit:'kg', unitPrice:3 }, { inventoryId:'aceite', name:'Aceite de oliva virgen extra', qty:5, unit:'l', unitPrice:8 }] } });
assert.equal(room.state.purchaseOrders[0].total, 70);
await act({ type:'purchase.status', id:'po1', status:'sent', via:'whatsapp' });

// Albarán: tomate 8 kg (faltan 2) a 3,30 € (más caro), aceite correcto, y un extra
const order = room.state.purchaseOrders[0];
const cmp = compareDelivery(order, [{ name:'TOMATE COLGAR', quantity:8, unitPrice:3.3 }, { name:'AOVE aceite oliva virgen extra 5L', quantity:5, unitPrice:8 }, { name:'Limones', quantity:1, unitPrice:2 }]);
assert.deepEqual(cmp.rows[0].issues, ['Faltan 2 kg', 'Precio 3.3 € en vez de 3 € pactado']);
assert.deepEqual(cmp.rows[1].issues, []); assert.equal(cmp.extras[0].name, 'Limones'); assert.equal(cmp.ok, false);
assert.match(claimMessage(order, cmp), /Tomate de colgar: Faltan 2 kg/);
await act({ type:'purchase.receive', id:'po1', received:[{ inventoryId:'tomate', name:'Tomate', qty:8, unit:'kg', unitPrice:3.3 }, { inventoryId:'aceite', name:'Aceite', qty:5, unit:'l', unitPrice:8 }], incidents:['Tomate: faltan 2 kg'] });
assert.equal(room.state.inventory.find(i => i.id === 'tomate').quantity, 18);
assert.equal(room.state.inventory.find(i => i.id === 'tomate').costPerUnit, 3.3);
assert.equal(room.state.purchaseOrders[0].status, 'partial');
assert.equal(room.state.priceAlerts[0].pct, 10); assert.match(room.state.priceAlerts[0].source, /albarán/);
await assert.rejects(act({ type:'purchase.receive', id:'po1', received:[] }), /cerrado/);

// Herramientas del asistente
await act({ type:'order.create', order:{ id:'o1', tableId:'B1', total:12.5, source:'staff', items:[{ itemId:'cafe', name:'Café', qty:1, lineTotal:12.5 }] } });
await act({ type:'order.pay', id:'o1', method:'Efectivo' });
assert.equal(runTool('resumen_ventas', { dias:1 }, room.state).total, 12.5);
assert.ok(runTool('margenes_platos', { solo_problemas:true }, room.state).platos.every(p => p.status !== 'ok'));
assert.deepEqual(runTool('alertas_precio', {}, room.state).alertas[0].platosAfectados, ['Tostada con tomate']);
const prep = runTool('preparar_pedido', { proveedor:'panaderia sol' }, room.state);
assert.equal(prep.pendienteDeConfirmar, true); assert.equal(prep._pending.actions[0].order.lines[0].name, 'Pan de payés');
assert.equal(runTool('cambiar_disponibilidad', { plato:'café', disponible:false }, room.state)._pending.actions[0].id, 'cafe');
assert.ok(SYSTEM_PROMPT.includes('Responde SÍ'));

// Conversación con un modelo simulado (formato OpenAI): pide preparar pedido → pendiente → "sí" lo crea
let calls = 0;
const fakeAI = { run:async (model, input) => {
  calls++;
  const last = input.messages[input.messages.length - 1];
  if (last.role === 'user') return { choices:[{ message:{ content:'', tool_calls:[{ id:'c1', type:'function', function:{ name:'preparar_pedido', arguments:JSON.stringify({ proveedor:'Panadería Sol' }) } }] } }] };
  assert.equal(last.role, 'tool');
  return { choices:[{ message:{ content:'Te preparo 4 kg de pan de payés para Panadería Sol. ¿Lo confirmo? Responde SÍ' } }] };
} };
const env = { AI:fakeAI };
const shopRoom = { fetch:r => room.fetch(r) };
let reply = await assistantReply(env, shopRoom, '34600999888', 'prepara el pedido de la panadería');
assert.match(reply, /Responde SÍ/); assert.ok(room.state.assistantPending['34600999888']);
const before = room.state.purchaseOrders.length;
reply = await assistantReply(env, shopRoom, '34600999888', 'Sí');
assert.match(reply, /Pedido creado/); assert.equal(room.state.purchaseOrders.length, before + 1); assert.equal(room.state.purchaseOrders[0].source, 'assistant');
assert.equal(room.state.assistantPending['34600999888'], undefined);

// Muse (API compatible con OpenAI)
const museCalls = [];
const museFetch = async (url, init) => { museCalls.push({ url, body:JSON.parse(init.body), auth:init.headers.authorization }); return Response.json({ choices:[{ message:{ content:'Ayer vendisteis 12,50 €.' } }] }); };
reply = await assistantReply({ ASSISTANT_PROVIDER:'muse', MUSE_API_KEY:'k' }, shopRoom, '34600999888', '¿cuánto vendimos?', { fetcher:museFetch });
assert.equal(reply, 'Ayer vendisteis 12,50 €.'); assert.equal(museCalls[0].url, 'https://api.meta.ai/v1/chat/completions'); assert.equal(museCalls[0].body.model, 'muse-spark-1.3'); assert.equal(museCalls[0].auth, 'Bearer k');
assert.equal(museCalls[0].body.tools[0].type, 'function');

// Webhook de WhatsApp: verificación, firma, número autorizado, deduplicado y respuesta
const wenv = { AI:{ run:async () => ({ choices:[{ message:{ content:'Hola 👋' } }] }) }, WHATSAPP_APP_SECRET:'s3cr3t', WHATSAPP_TOKEN:'tok', WHATSAPP_PHONE_NUMBER_ID:'123', WHATSAPP_VERIFY_TOKEN:'vt' };
const getRoom = () => shopRoom;
let res = await handleWhatsApp(new Request('https://kh/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42'), wenv, null, getRoom, 'el-rincon');
assert.equal(await res.text(), '42');
const payload = id => JSON.stringify({ entry:[{ changes:[{ value:{ messages:[{ id, from:'34600999888', type:'text', text:{ body:'hola' } }] } }] }] });
const sign = b => 'sha256=' + crypto.createHmac('sha256', 's3cr3t').update(b).digest('hex');
const sent = [];
const gfetch = async (url, init) => { sent.push({ url, body:JSON.parse(init.body) }); return new Response('{}'); };
res = await handleWhatsApp(new Request('https://kh/api/whatsapp/webhook', { method:'POST', body:payload('m1'), headers:{ 'x-hub-signature-256':'sha256=00' } }), wenv, null, getRoom, 'el-rincon', gfetch);
assert.equal(res.status, 401);
res = await handleWhatsApp(new Request('https://kh/api/whatsapp/webhook', { method:'POST', body:payload('m1'), headers:{ 'x-hub-signature-256':sign(payload('m1')) } }), wenv, null, getRoom, 'el-rincon', gfetch);
assert.equal(res.status, 200); assert.equal(sent.length, 0); // número no autorizado
await act({ type:'settings.update', patch:{ assistantPhones:['+34 600 999 888'] } });
for (let i = 0; i < 2; i++) await handleWhatsApp(new Request('https://kh/api/whatsapp/webhook', { method:'POST', body:payload('m2'), headers:{ 'x-hub-signature-256':sign(payload('m2')) } }), wenv, null, getRoom, 'el-rincon', gfetch);
assert.equal(sent.length, 1); // el reintento de Meta no responde dos veces
assert.equal(sent[0].url, 'https://graph.facebook.com/v27.0/123/messages'); assert.equal(sent[0].body.to, '34600999888'); assert.equal(sent[0].body.text.body, 'Hola 👋');

// El webhook no pide la contraseña de staging; el resto sí
const senv = { STAGING_PROTECTED:'true', STAGING_PASSWORD:'p', RESTAURANT_ROOM:{ idFromName:x => x, get:() => shopRoom }, ASSETS:{ fetch:() => new Response('a') } };
assert.equal((await worker.fetch(new Request('https://kh/api/state'), senv, {})).status, 401);
assert.equal((await worker.fetch(new Request('https://kh/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=x'), senv, {})).status, 403);

console.log('purchasing + assistant: OK');
