// node test/lovable-link.test.mjs — enlace con Lovable contra un Supabase simulado:
// venta, respuesta perdida, sin internet, reservas, PIN y datos personales fuera del estado.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createDiskStorage } from '../bridge/kouzina-local.mjs';
import { RestaurantRoom } from '../src/worker.js';
import { bookingWarnings, madridDay, normalizeUrl, slotsForDay } from '../src/lovable-link.js';

assert.equal(normalizeUrl('abc.supabase.co/'), 'https://abc.supabase.co');
assert.equal(normalizeUrl('http://abc.supabase.co'), ''); // la contraseña nunca viaja sin cifrar
assert.deepEqual(slotsForDay('13:00-14:00,23:30-00:30', 30), ['13:00', '13:30', '23:30', '00:00']);
assert.deepEqual(bookingWarnings(null, [], {}), []);

// ── Supabase simulado: lo justo de Auth y PostgREST ──
const id = () => crypto.randomUUID();
const dish = id(), meat = id(), user = id(), today = madridDay();
const db = {
  user_roles:[{ id:id(), user_id:user, role:'admin' }],
  restaurant_settings:[{ id:1, name:'Prueba', capacity:40, max_party_size:12, slot_minutes:30, opening_hours:Object.fromEntries(['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo'].map(d => [d, '13:00-16:00'])), zones:['Sala'], zone_capacity:{}, table_turn_minutes:120 }],
  restaurant_tables:[{ id:id(), name:'B1', zone:'Sala', seats:4, active:true }],
  menu_items:[{ id:dish, name:'Tostada con tomate', price:2.2 }], menu_categories:[],
  ingredients:[{ id:meat, name:'Pan', unit:'g', stock:1000, min_stock:100, cost_per_unit:0.002 }],
  recipe_items:[{ id:id(), menu_item_id:dish, ingredient_id:meat, quantity:50 }],
  reservations:[{ id:id(), status:'confirmed', channel:'whatsapp', customer_name:'Clienta Secreta', reservation_date:today, reservation_time:'14:00:00', party_size:2, updated_at:'2026-01-01' }],
  waitlist_entries:[], orders:[], order_items:[], stock_movements:[], reservation_events:[]
};
let down = false, dropNext = null;
const server = http.createServer(async (req, res) => {
  if (down) return req.socket.destroy();
  let raw = ''; for await (const c of req) raw += c;
  const body = raw ? JSON.parse(raw) : null, url = new URL(req.url, 'http://x'), q = url.searchParams, name = url.pathname.split('/').pop();
  const reply = (status, data) => { if (dropNext?.test(url.pathname)) { dropNext = null; return req.socket.destroy(); } res.writeHead(status, { 'content-type':'application/json' }); res.end(status === 204 ? undefined : JSON.stringify(data)); };
  if (url.pathname === '/auth/v1/token') return body.password === 'buena' ? reply(200, { access_token:'a.b.c', expires_in:3600, user:{ id:user } }) : reply(400, { error_code:'invalid_credentials', msg:'Invalid login credentials' });
  if (name === 'validate_order') {
    const order = db.orders.find(o => o.id === body._order_id);
    if (order.status !== 'pending_validation') return reply(400, { code:'P0001', message:'La comanda ya no está pendiente de validar' });
    order.status = 'validated';
    for (const line of db.order_items.filter(i => i.order_id === order.id)) for (const r of db.recipe_items.filter(x => x.menu_item_id === line.menu_item_id)) db.ingredients.find(i => i.id === r.ingredient_id).stock -= r.quantity * line.quantity;
    return reply(200, null);
  }
  if (name === 'adjust_stock') { db.ingredients.find(i => i.id === body._ingredient_id).stock += body._change; db.stock_movements.push({ id:id(), ingredient_id:body._ingredient_id, reason:body._reason }); return reply(200, null); }
  const table = db[name]; assert.ok(table, `tabla ${name}`);
  const match = row => [...q].every(([k, v]) => {
    if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(k)) return true;
    const [, op, value] = v.match(/^([a-z]+)\.(.*)$/s);
    return op === 'eq' ? String(row[k]) === value : op === 'gte' ? row[k] >= value : op === 'lte' ? row[k] <= value : op === 'like' ? String(row[k]).includes(value.replaceAll('*', '')) : op === 'in' ? value.slice(1, -1).split(',').includes(row[k]) : assert.fail(v);
  });
  if (req.method === 'GET') return reply(200, table.filter(match));
  if (req.method === 'POST') { const rows = [body].flat().map(r => ({ id:id(), ...r })).filter(r => !table.some(x => x.id === r.id)); table.push(...rows); return reply(201, rows); }
  if (req.method === 'PATCH') { const rows = table.filter(match); rows.forEach(r => Object.assign(r, body)); return reply(200, rows); }
  return reply(204);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-link-'));
async function open(env = { KOUZINA_LOCAL:true }) {
  const room = new RestaurantRoom({ id:{ toString:() => 't' }, storage:createDiskStorage(dir), blockConcurrencyWhile:f => f(), getWebSockets:() => [], acceptWebSocket() {} }, env);
  await room.ready; return room;
}
let room = await open();
const call = async (p, body, headers = {}) => { const r = await room.fetch(new Request(`https://x${p}`, body ? { method:'POST', body:JSON.stringify(body), headers } : { headers })); return { status:r.status, body:await r.json() }; };
const sell = async (orderId, qty, discountPercent = 0) => {
  for (const a of [{ type:'table.item.add', tableId:'B1', orderId, item:{ itemId:'tostada', name:'Tostada con tomate', qty, modifiers:[], courses:[], lineTotal:2.2 * qty } }, null]) {
    const r = await call('/api/action', a || { type:'table.account.close', tableId:'B1', orderIds:room.state.orders.filter(o => o.tableId === 'B1').map(o => o.id), method:'Efectivo', discountPercent });
    assert.equal(r.status, 200, JSON.stringify(r.body.error));
  }
};
const stock = () => db.ingredients[0].stock;

// Conexión
const cfg = { url, key:'publica', email:'tpv@local', password:'buena' };
assert.match((await call('/api/reservas/config', { ...cfg, password:'mala' })).body.error, /contraseña/);
let r = await call('/api/reservas/config', cfg);
assert.equal(r.status, 200, r.body.error); assert.equal(r.body.role, 'admin'); assert.ok(!JSON.stringify(r.body).includes('buena'));
assert.equal(room.state.inventory.find(i => i.name === 'Pan').quantity, 1000);

// Venta: descuenta aquí y allí una sola vez, aunque haya descuento o se pierda una respuesta
await sell('v1', 2, 50); await room.link.sync({ full:true });
assert.equal(stock(), 900); assert.equal(db.orders[0].source, 'kouzina'); assert.equal(db.orders[0].status, 'paid');
await sell('v2', 1); dropNext = /validate_order/; await room.link.sync();
assert.equal(room.link.queue.length, 1); await room.link.sync({ full:true });
assert.equal(stock(), 850); assert.equal(db.orders.length, 2);

// Sin internet y con reinicio: la cola sobrevive y llega en orden
down = true; await sell('v3', 1); await room.link.sync(); room = await open(); assert.equal(room.link.queue.length, 1);
assert.equal((await call('/api/reservas')).body.reservations.length, 1); // se siguen viendo
down = false; await room.link.sync({ full:true }); assert.equal(stock(), 800); assert.equal(room.link.queue.length, 0);

// Reservas: aviso fuera de horario, sentar y completar al cobrar; sin datos personales en el estado
const day = madridDay(Date.now(), 3), base = { op:'create', customer_name:'Ana', reservation_date:day, party_size:2 };
r = await call('/api/reservas', { ...base, reservation_time:'04:00' }); assert.equal(r.status, 409); assert.equal(r.body.confirm, true);
r = await call('/api/reservas', { ...base, reservation_time:'14:00' }); assert.equal(r.status, 200, r.body.error);
await room.link.sync(); assert.equal(db.reservations.find(x => x.customer_name === 'Ana').status, 'confirmed');
const guest = db.reservations[0];
r = await call('/api/reservas', { op:'seat', id:guest.id, tableId:'B1' }); assert.equal(r.status, 200, r.body.error);
await sell('v4', 1); await room.link.sync(); assert.equal(guest.status, 'completed');
assert.ok(!JSON.stringify(room.state).includes('Clienta Secreta')); assert.ok(!JSON.stringify(room.state).includes('buena'));

// Nube accesible desde internet: sin PIN no hay datos
const local = room; room = await open({});
r = await call('/api/reservas'); assert.equal(r.status, 401); assert.ok(!JSON.stringify(r.body).includes('Clienta Secreta'));
room = local;

// Desconectar borra la contraseña y las reservas del disco
r = await call('/api/reservas/config', { clear:true }); assert.equal(r.body.linked, false);
assert.ok(!fs.readdirSync(dir).some(f => f.startsWith('link')));
server.close(); server.closeAllConnections();
console.log('enlace con Lovable: ok');
process.exit(0);
