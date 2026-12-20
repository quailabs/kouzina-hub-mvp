// node test/backoffice.test.mjs — albaranes sin pedido, recuentos, mermas, escandallo (rendimiento,
// PVP sugerido, consumo por receta), ingeniería de menú, mensajes de pedido e IA con clave propia.
import assert from 'node:assert/strict';
import { RestaurantRoom } from '../src/worker.js';
import { dishMargins, menuEngineering, stockValue, suggestedPrice, convertQty, recipeBreakdown, orderMessage, orderSubject, sanitizeSupplier } from '../src/purchasing.js';
import { aiComplete, sanitizeAiConfig } from '../src/ai.js';
import { zinaRecommendations } from '../src/zina.js';
import { runTool } from '../src/assistant.js';

const store = new Map();
const storage = { get:async k => structuredClone(store.get(k)), put:async (k, v) => { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) store.set(a, structuredClone(b)); else store.set(k, structuredClone(v)); }, list:async () => new Map(), getAlarm:async () => null, setAlarm:async () => {}, delete:async k => store.delete(k) };
const calls = [];
const AI_FETCH = async (url, init) => {
  calls.push({ url, init, body:JSON.parse(init.body) });
  if (init.headers['x-api-key'] === 'mala') return new Response(JSON.stringify({ error:{ message:'invalid x-api-key' } }), { status:401 });
  const text = url.includes('anthropic') && JSON.parse(init.body).messages[0].content.some(c => c.type === 'image')
    ? JSON.stringify({ supplier:'Carnes Paco', number:'A-77', lines:[{ name:'Solomillo de cerdo', quantity:2, unit:'kg', unitPrice:9.5 }], confidence:'high' }) : 'OK';
  return new Response(JSON.stringify({ content:[{ type:'text', text }] }), { status:200 });
};
const room = new RestaurantRoom({ id:{ toString:() => 'b1' }, storage, blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} }, { AI_FETCH });
await room.ready;
const call = async (path, body, method = 'POST') => { const r = await room.fetch(new Request('https://x' + path, { method, body: body ? JSON.stringify(body) : undefined })); return { status:r.status, data:await r.json() }; };
const act = async a => { const { status, data } = await call('/api/action', a); if (status !== 200) throw new Error(data.error); return data.state; };

assert.equal(convertQty(250, 'g', 'kg'), 0.25); assert.equal(convertQty(2, 'l', 'ml'), 2000); assert.equal(convertQty(1, 'kg', 'l'), null); assert.equal(convertQty(3, 'uds', 'unidades'), 3);

// Inventario: patata con rendimiento del 80 % (pelado), aceite, ginebra en botella
await act({ type:'inventory.update', inventory:[
  { id:'patata', name:'Patata', unit:'kg', quantity:20, costPerUnit:1, costUnit:'kg', yieldPct:80, supplier:'Frutas Ana' },
  { id:'aceite', name:'Aceite girasol', unit:'l', quantity:10, costPerUnit:2, costUnit:'l' },
  { id:'gin', name:'Ginebra', kind:'bottle', unit:'botellas', quantity:1, totalMl:700, remainingMl:700, costPerUnit:21, costUnit:'unidad' }
] });
assert.equal(room.state.inventory[0].yieldPct, 80);
assert.equal(stockValue(room.state.inventory), 20 + 20 + 21);

// Escandallo: patatas bravas = 400 g patata + 50 ml aceite, 2 raciones; PVP 5,50 € (IVA 10 %)
await act({ type:'menu.item.save', categoryId:'comidas', id:'bravas', name:'Patatas bravas', price:5.5 });
await act({ type:'recipes.update', recipes:[{ id:'r-bravas', menuItemId:'bravas', servings:2, ingredients:[{ inventoryId:'patata', quantity:400, unit:'g' }, { inventoryId:'aceite', quantity:50, unit:'ml' }] }] });
const br = dishMargins(room.state).rows.find(r => r.id === 'bravas');
assert.ok(br, 'el plato nuevo aparece en márgenes');
assert.equal(br.cost, 0.3); // (0,4 kg × 1 € / 0,8 + 0,05 l × 2 €) / 2 = (0,5 + 0,1) / 2
assert.equal(br.suggestedPrice, suggestedPrice(0.3, 30, 10)); assert.equal(suggestedPrice(0.3, 30, 10), 1.1);
assert.equal(dishMargins({ ...room.state, recipes:[{ menuItemId:'cerveza', ingredients:[{ inventoryId:'gin', quantity:5, unit:'cl' }] }] }).rows.find(r => r.id === 'cerveza').cost, 1.5); // 50 ml de 700 ml a 21 €
assert.deepEqual(recipeBreakdown(room.state.recipes[0], room.state.inventory).map(l => l.cost), [0.25, 0.05]);

// Venta de 3 raciones: descuenta 3 × 200 g / 0,8 = 0,75 kg de patata y 75 ml de aceite
await act({ type:'order.create', order:{ id:'o1', tableId:'B1', total:16.5, source:'staff', items:[{ itemId:'bravas', name:'Patatas bravas', qty:3, lineTotal:16.5 }] } });
await act({ type:'order.pay', id:'o1', method:'Efectivo' });
assert.equal(room.state.inventory.find(i => i.id === 'patata').quantity, 19.25);
assert.equal(room.state.inventory.find(i => i.id === 'aceite').quantity, 9.925);

// Ingeniería de menú con ventas
const eng = menuEngineering(room.state);
assert.equal(eng.rows.find(r => r.id === 'bravas').sold, 3);
assert.equal(eng.rows.find(r => r.id === 'bravas').klass, 'estrella');

// Albarán sin pedido: patata a 1,20 €/kg (sube 20 %) + producto nuevo, con precio por gramo convertido
await act({ type:'delivery.record', note:{ id:'alb1', supplier:'Frutas Ana', number:'F-123', date:'2026-12-20', lines:[
  { inventoryId:'patata', name:'Patata', qty:10, unit:'kg', unitPrice:1.2 },
  { inventoryId:'', name:'Cebolla morada', qty:5, unit:'kg', unitPrice:1.5, newItem:true },
  { inventoryId:'aceite', name:'Aceite', qty:500, unit:'ml', unitPrice:0.0025 }
] } });
const patata = room.state.inventory.find(i => i.id === 'patata');
assert.equal(patata.quantity, 29.25); assert.equal(patata.costPerUnit, 1.2);
assert.equal(room.state.inventory.find(i => i.id === 'aceite').quantity, 10.425);
assert.equal(room.state.inventory.find(i => i.id === 'aceite').costPerUnit, 2.5);
const cebolla = room.state.inventory.find(i => i.name === 'Cebolla morada');
assert.equal(cebolla.quantity, 5); assert.equal(cebolla.supplier, 'Frutas Ana');
assert.equal(room.state.deliveryNotes[0].total, 12 + 7.5 + 1.25);
assert.ok(room.state.priceAlerts.some(a => a.inventoryId === 'patata' && a.pct === 20));
await act({ type:'delivery.record', note:{ id:'alb1', supplier:'Frutas Ana', lines:[{ inventoryId:'patata', name:'Patata', qty:10, unit:'kg' }] } });
assert.equal(room.state.inventory.find(i => i.id === 'patata').quantity, 29.25, 'el mismo albarán no se suma dos veces');

// Recepción de un pedido también queda en el histórico de albaranes
await act({ type:'purchase.create', order:{ id:'po1', supplier:'Frutas Ana', lines:[{ inventoryId:'patata', name:'Patata', qty:5, unit:'kg', unitPrice:1.2 }] } });
await act({ type:'purchase.receive', id:'po1', received:[{ inventoryId:'patata', name:'Patata', qty:5, unit:'kg', unitPrice:1.2 }], incidents:[] });
assert.equal(room.state.deliveryNotes[0].orderId, 'po1');

// Merma y recuento
await act({ type:'inventory.waste', inventoryId:'patata', qty:500, unit:'g', reason:'Estropeado' });
assert.equal(room.state.inventory.find(i => i.id === 'patata').quantity, 33.75);
assert.equal(room.state.waste[0].cost, 0.6);
await act({ type:'inventory.waste', inventoryId:'gin', qty:70, unit:'ml', reason:'Rotura' });
assert.equal(room.state.inventory.find(i => i.id === 'gin').remainingMl, 630);
await act({ type:'inventory.count', counts:[{ id:'patata', qty:20 }, { id:'aceite', qty:10.425 }] });
assert.deepEqual(room.state.stockCounts[0].lines.map(l => l.diff), [-13.75, 0]);
assert.equal(room.state.stockCounts[0].diffValue, -16.5);
assert.equal(room.state.inventory.find(i => i.id === 'patata').quantity, 20);

// Zina: recomendaciones con datos reales
await act({ type:'inventory.update', inventory:room.state.inventory.map(i => i.id === 'aceite' ? { ...i, minStock:20, supplier:'Aceites Sur', expiry:new Date(Date.now() + 86400000).toISOString().slice(0, 10) } : i) });
await act({ type:'suppliers.update', suppliers:[{ name:'Aceites Sur', minOrder:100, orderDays:'L,M,X,J,V,S,D' }] });
const recs = zinaRecommendations(room.state);
const ids = recs.map(r => r.id);
assert.ok(ids.includes('waste')); assert.ok(ids.some(id => id.startsWith('count-')));
assert.ok(ids.includes('exp-aceite')); assert.ok(ids.includes('eng-bravas'));
const buy = recs.find(r => r.id === 'buy-Aceites Sur'); assert.match(buy.title, /hoy toca/); assert.match(buy.detail, /pedido mínimo de 100,00 €/);
assert.equal(recs[0].priority, 1);
assert.ok(runTool('recomendaciones', { area:'Inventario' }, room.state).recomendaciones.every(r => r.area === 'Inventario'));
const bo = await call('/api/backoffice', null, 'GET');
assert.equal(bo.status, 200); assert.ok(bo.data.stockValue > 0); assert.equal(bo.data.purchasesBySupplier['Frutas Ana'], 26.75);

// Mensaje de pedido (lo manda el usuario por WhatsApp o correo)
const sup = sanitizeSupplier({ name:'Frutas Ana', contact:'Ana López', phone:'+34 600 111 222', orderDays:'L, X, V', minOrder:'60' });
assert.equal(sup.minOrder, 60); assert.equal(sup.orderDays, 'L, X, V');
const msg = orderMessage({ supplier:'Frutas Ana', deliveryDate:'2026-12-22', lines:[{ qty:12.5, unit:'kg', name:'Patata' }] }, 'Los Portales', sup);
assert.match(msg, /^Hola Ana, os hacemos el siguiente pedido para Los Portales:/);
assert.match(msg, /• 12,5 kg de Patata/); assert.match(msg, /Entrega: martes, 22 de diciembre/);
assert.equal(orderSubject({ deliveryDate:'2026-12-22' }, 'Los Portales'), 'Pedido de Los Portales para el martes, 22 de diciembre');

// IA con clave propia: no se guarda si la clave falla; nunca sale en el estado
assert.equal(sanitizeAiConfig({ provider:'otro', apiKey:'x' }), null);
let r = await call('/api/ai/config', { provider:'anthropic', apiKey:'mala' });
assert.equal(r.status, 400); assert.match(r.data.error, /no es válida/);
r = await call('/api/ai/config', { provider:'anthropic', apiKey:'sk-ant-buena-1234' });
assert.equal(r.status, 200); assert.equal(r.data.keySet, true); assert.equal(r.data.keyEnd, '1234'); assert.equal(r.data.model, 'claude-sonnet-5-5');
assert.ok(!JSON.stringify(room.state).includes('sk-ant'));
assert.ok(!JSON.stringify((await call('/api/ai/config', null, 'GET')).data).includes('buena'));
r = await call('/api/ai/albaran', { image:'aGVsbG8=', mimeType:'image/jpeg' });
assert.equal(r.status, 200); assert.equal(r.data.result.supplier, 'Carnes Paco'); assert.equal(r.data.result.lines[0].unitPrice, 9.5);
const last = calls.at(-1);
assert.equal(last.url, 'https://api.anthropic.com/v1/messages'); assert.equal(last.init.headers['x-api-key'], 'sk-ant-buena-1234');
assert.equal(last.body.messages[0].content[0].source.data, 'aGVsbG8=');
// Cambiar de modelo sin volver a pegar la clave
r = await call('/api/ai/config', { provider:'anthropic', model:'claude-haiku-5-5', test:false });
assert.equal(r.data.keySet, true); assert.equal(r.data.model, 'claude-haiku-5-5');
r = await call('/api/ai/config', { clear:true });
assert.equal(r.data.keySet, false);
r = await call('/api/ai/albaran', { image:'aGVsbG8=' });
assert.equal(r.status, 502); assert.match(r.data.error, /Configuración → IA/);
r = await call('/api/ai/zina', {}); assert.equal(r.status, 502);

// Formato de OpenAI y Gemini
const seen = [];
const fake = async (url, init) => { seen.push({ url, init, body:JSON.parse(init.body) }); return new Response(JSON.stringify(url.includes('openai') ? { choices:[{ message:{ content:'{"ok":1}' } }] } : { candidates:[{ content:{ parts:[{ text:'{"ok":2}' }] } }] }), { status:200 }); };
assert.equal((await aiComplete({ cfg:{ provider:'openai', model:'gpt-6.2-sol', apiKey:'sk-o' }, fetchImpl:fake, system:'s', text:'t', image:'AAA', json:true })).text, '{"ok":1}');
assert.equal(seen[0].init.headers.authorization, 'Bearer sk-o'); assert.equal(seen[0].body.response_format.type, 'json_object');
assert.equal(seen[0].body.messages[1].content[1].image_url.url, 'data:image/jpeg;base64,AAA');
assert.equal((await aiComplete({ cfg:{ provider:'gemini', model:'gemini-3.8-flash', apiKey:'AIza' }, fetchImpl:fake, system:'s', text:'t', image:'BBB', json:true })).text, '{"ok":2}');
assert.match(seen[1].url, /models\/gemini-3\.8-flash:generateContent$/); assert.equal(seen[1].init.headers['x-goog-api-key'], 'AIza');
assert.equal(seen[1].body.contents[0].parts[0].inline_data.data, 'BBB');

console.log('backoffice ok');
