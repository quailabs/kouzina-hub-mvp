// Enlace con el proyecto de Lovable (quailabs/reserva-f-cil-ai): reservas e inventario.
//
// Quién manda en cada cosa:
//  - Lovable: reservas, mesas reservables, existencias, costes y recetas.
//  - Kouzina: carta, precios, cobros y facturas.
//
// Kouzina entra con una cuenta del equipo de ese proyecto por la API de Supabase, con las
// mismas reglas de acceso que el panel de Lovable. No hace falta cambiar su base de datos.
//  - Cada venta cobrada se registra allí como comanda ya cobrada (validate_order descuenta
//    el stock según la receta y alimenta la previsión de consumo).
//  - Existencias, costes, mínimos y recetas se copian aquí, así que márgenes, alertas, Zina
//    y pedidos funcionan con esos datos.
//  - Las reservas se guardan también aquí: sin internet se siguen viendo y cambiando.
//
// Todo lo que se hace aquí entra en una cola que se guarda a la vez que el cobro y se envía
// en orden cuando hay internet. Cada operación se puede repetir sin duplicar nada.
// La contraseña y los datos personales viven fuera de this.state (que ve cualquier carta QR).
import { convertQty, normUnit, priceChanges } from './purchasing.js';

const PULL_EVERY_MS = 5 * 60 * 1000;
const FRESH_MS = 20 * 1000;
const MAX_BACKOFF_MS = 2 * 60 * 1000;
const PAGE = 1000;
const MAX_INVENTORY = 300;
const DAYS_AHEAD = 90;
export const RES_STATUS = ['pending', 'confirmed', 'rejected', 'cancelled', 'completed'];
const DAY_KEYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
const REMOTE_UNITS = { g:'g', kg:'g', ml:'ml', cl:'ml', l:'ml', u:'ud' };
const RES_FIELDS = 'id,status,channel,customer_name,customer_phone,customer_email,reservation_date,reservation_time,party_size,zone,occasion,allergies,notes,ai_summary,ai_flags,table_id,created_at,updated_at';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers:{ 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' } });
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const round = (n, d = 3) => Math.round(Number(n) * 10 ** d) / 10 ** d;
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const toMin = t => { const [h = 0, m = 0] = String(t).split(':').map(Number); return h * 60 + m; };
const hhmm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const isUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
export function madridDay(now = Date.now(), plusDays = 0) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/Madrid', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date(now));
  return new Date(Date.parse(`${day}T12:00:00Z`) + plusDays * 86400000).toISOString().slice(0, 10);
}
async function sha256(text) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ── Cliente mínimo de Supabase (Auth + PostgREST) ──
export class LinkError extends Error {
  constructor(message, { retry = false, code = '', status = 0 } = {}) { super(message); this.retry = retry; this.code = code; this.status = status; }
}
export function normalizeUrl(raw) {
  let u; try { u = new URL(/^https?:\/\//i.test(String(raw || '').trim()) ? String(raw).trim() : `https://${String(raw || '').trim()}`); } catch (_) { return ''; }
  if (!u.hostname.includes('.') && u.hostname !== 'localhost') return '';
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) return '';
  return u.origin;
}
export class SupabaseClient {
  constructor({ url, key, email, password }) { Object.assign(this, { url, key, email, password, token:'', expiresAt:0, userId:'' }); }
  async raw(path, init) {
    try { return await fetch(this.url + path, { ...init, signal:AbortSignal.timeout(15000) }); }
    catch (_) { throw new LinkError('Sin conexión con Lovable', { retry:true }); }
  }
  async login() {
    const res = await this.raw('/auth/v1/token?grant_type=password', { method:'POST', headers:{ apikey:this.key, 'content-type':'application/json' }, body:JSON.stringify({ email:this.email, password:this.password }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      const msg = String(data.msg || data.error_description || data.message || '');
      if (res.status >= 500 || res.status === 429) throw new LinkError(`Lovable no responde (${res.status})`, { retry:true, status:res.status });
      if (/not confirmed/i.test(msg)) throw new LinkError('Falta confirmar el correo de esa cuenta en Lovable.', { code:'auth', status:res.status });
      if (/invalid login|invalid_grant|invalid credentials/i.test(msg) || data.error_code === 'invalid_credentials') throw new LinkError('El correo o la contraseña no son correctos.', { code:'auth', status:res.status });
      throw new LinkError(`No se pudo entrar en Lovable: ${msg || `error ${res.status}`}. Revisa la dirección y la clave.`, { code:'auth', status:res.status });
    }
    this.token = data.access_token; this.userId = data.user?.id || '';
    this.expiresAt = Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000 - 60000;
  }
  async req(method, path, { body, prefer } = {}, again = true) {
    if (!this.token || Date.now() > this.expiresAt) await this.login();
    const res = await this.raw(`/rest/v1/${path}`, { method, headers:{ apikey:this.key, authorization:`Bearer ${this.token}`, 'content-type':'application/json', ...(prefer ? { prefer } : {}) }, body:body === undefined ? undefined : JSON.stringify(body) });
    if (res.status === 401 && again) { this.token = ''; return this.req(method, path, { body, prefer }, false); }
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!res.ok) throw new LinkError(data?.message || `Lovable respondió ${res.status}`, { retry:res.status >= 500 || [401, 408, 429].includes(res.status), code:data?.code || '', status:res.status });
    return data;
  }
  async all(table, query, order = 'id') {
    const out = [];
    for (let offset = 0; offset < 20 * PAGE; offset += PAGE) {
      const rows = await this.req('GET', `${table}?${query}&order=${order}&limit=${PAGE}&offset=${offset}`);
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
    return out;
  }
  insertOnce(table, rows) { return this.req('POST', `${table}?on_conflict=id`, { body:rows, prefer:'resolution=ignore-duplicates,return=minimal' }); }
  // Con RLS, un cambio sin permiso no da error: devuelve cero filas.
  async patch(table, id, body) {
    const rows = await this.req('PATCH', `${table}?id=eq.${id}&select=id`, { body, prefer:'return=representation' });
    if (!rows?.length) throw new LinkError('No existe en Lovable o la cuenta no tiene permiso para cambiarlo', { code:'norows' });
  }
}

// ── Reglas de reservas (las mismas que en Lovable: availability.server.ts y table-assignment.ts) ──
export function slotsForDay(hours, step) {
  const out = [];
  for (const range of String(hours || '').split(',')) {
    const [a, b] = range.trim().split('-'); if (!a || !b) continue;
    const start = toMin(a); let end = toMin(b); if (end <= start) end += 1440;
    for (let t = start; t < end; t += step) out.push(hhmm(t));
  }
  return out;
}
export function bookingWarnings(settings, reservations, r) {
  if (!settings) return [];
  const step = settings.slot_minutes || 30, out = [];
  if (r.party_size > settings.max_party_size) out.push(`El grupo máximo por reserva es de ${settings.max_party_size} personas`);
  const hours = settings.opening_hours?.[DAY_KEYS[new Date(`${r.reservation_date}T12:00:00Z`).getUTCDay()]];
  const slots = slotsForDay(hours, step);
  if (!slots.length) return [...out, 'El restaurante está cerrado ese día'];
  const slotOf = time => slots.find(s => toMin(time) >= toMin(s) && toMin(time) < toMin(s) + step) || null;
  const slot = slotOf(r.reservation_time);
  if (!slot) return [...out, `Esa hora está fuera del horario de ese día (${String(hours).replace(/\s*,\s*/g, ' y ')})`];
  const zones = settings.zones || [], zone = zones.find(z => norm(z) === norm(r.zone)) || null;
  const own = Number(settings.zone_capacity?.[zone]);
  const capacity = !zone ? settings.capacity : own > 0 ? Math.floor(own) : Math.max(1, Math.floor(settings.capacity / Math.max(1, zones.length)));
  const taken = reservations.filter(x => x.id !== r.id && x.reservation_date === r.reservation_date && ['pending', 'confirmed'].includes(x.status) && (!zone || norm(x.zone) === norm(zone)) && slotOf(x.reservation_time) === slot).reduce((s, x) => s + x.party_size, 0);
  const left = Math.max(0, capacity - taken);
  if (r.party_size > left) out.push(`No quedan plazas${zone ? ` en ${zone}` : ''} a las ${slot} (quedan ${left} de ${capacity})`);
  return out;
}
export function tableClash(reservations, r, turn = 120) {
  if (!r.table_id || !['pending', 'confirmed'].includes(r.status)) return null;
  return reservations.find(x => x.id !== r.id && x.table_id === r.table_id && x.reservation_date === r.reservation_date && ['pending', 'confirmed'].includes(x.status) && Math.abs(toMin(x.reservation_time) - toMin(r.reservation_time)) < turn) || null;
}

function reservationInput(b, base = {}) {
  const r = { ...base };
  const has = k => b[k] !== undefined;
  if (has('customer_name')) r.customer_name = str(b.customer_name, 200);
  if (has('reservation_date')) r.reservation_date = str(b.reservation_date, 10);
  if (has('reservation_time')) r.reservation_time = str(b.reservation_time, 5);
  if (has('party_size')) r.party_size = Math.round(Number(b.party_size));
  for (const [k, max] of [['customer_phone', 50], ['customer_email', 200], ['zone', 100], ['occasion', 200], ['allergies', 500], ['notes', 2000]]) if (has(k)) r[k] = str(b[k], max) || null;
  if (!r.customer_name) return { error:'Falta el nombre' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.reservation_date || '') || Number.isNaN(Date.parse(r.reservation_date))) return { error:'Falta la fecha' };
  if (!/^([01]\d|2[0-3]):[0-5]\d/.test(r.reservation_time || '')) return { error:'Falta la hora' };
  if (!(r.party_size >= 1 && r.party_size <= 200)) return { error:'Indica cuántas personas son' };
  return { r };
}

export class LovableLink {
  constructor(room) {
    this.room = room; this.cfg = null; this.db = null; this.ops = []; this.queue = [];
    this.syncing = null; this.seq = 0; this.pinFails = [];
  }
  get storage() { return this.room.ctx.storage; }
  async load() {
    const s = this.storage;
    this.cfg = (await s.get('link:config')) || null;
    if (!this.cfg) return;
    this.maps = (await s.get('link:maps')) || { tables:{}, dishes:{}, items:{} };
    this.cache = (await s.get('link:cache')) || { reservations:[], tables:[], dishes:[], recipes:{}, ingredients:[], settings:null, seated:{} };
    this.status = (await s.get('link:status')) || { pulledAt:0, fullAt:0, error:'', attempts:0, retryAt:0, failures:[] };
    this.queue = [...(await s.list({ prefix:'link:op:' })).values()].sort((a, b) => a.key < b.key ? -1 : 1);
    this.db = new SupabaseClient(this.cfg);
  }
  // Con servidor propio en el local, el enlace lo lleva el local; la nube es una copia.
  get mirrored() { return Boolean(this.room.state.hub?.managed && !this.room.env?.KOUZINA_LOCAL); }
  get active() { return Boolean(this.cfg) && !this.mirrored; }
  get admin() { return this.cfg?.role === 'admin'; }

  // ── Cola ──
  push(op) {
    op.key = `link:op:${String(Date.now()).padStart(14, '0')}-${String(this.seq++ % 1e6).padStart(6, '0')}`;
    op.at = op.at || Date.now();
    this.ops.push(op);
  }
  // Operaciones de la acción en curso: se guardan en la misma escritura que el estado.
  begin() { this.ops = []; }
  commit(entries) {
    if (!this.ops.length) return false;
    for (const op of this.ops) entries[op.key] = op;
    this.queue.push(...this.ops); this.ops = [];
    return true;
  }
  nextAt() {
    if (!this.active || this.syncing) return Infinity;
    if (this.status.retryAt > Date.now()) return this.status.retryAt;
    return this.queue.length ? Date.now() : this.status.pulledAt + PULL_EVERY_MS;
  }

  // ── Lo que pasa en el TPV ──
  remoteQty(link, item, qty) { return convertQty(qty, item.unit || link.unit, link.unit); }
  recipeHandled(itemId) { const dish = this.maps.dishes[itemId]?.id; return Boolean(dish && this.cache.recipes[dish]?.length); }
  // factor: descuento o invitación, para que el historial de Lovable cuadre con lo cobrado.
  sale(order, factor, consumeLine) {
    const inventory = this.room.state.inventory, lines = [];
    for (const line of order.items || []) {
      const handled = this.recipeHandled(line.itemId);
      const before = handled ? null : new Map(inventory.map(i => [i.id, Number(i.quantity) || 0]));
      consumeLine(line);
      const qty = Math.max(1, Math.round(Number(line.qty) || 1));
      lines.push({ id:crypto.randomUUID(), dish:this.maps.dishes[line.itemId]?.id || null, name:str(line.name, 200) || 'Producto', qty, price:round(Number(line.lineTotal || 0) * factor / qty, 2),
        options:[...(line.modifiers || []).map(m => ({ group:'Extra', choice:String(m), price:0 })), ...(line.courses || []).map(c => ({ group:c.courseName || 'Plato', choice:c.optionName || '', price:0 }))] });
      // Plato con receta solo en Kouzina: su consumo se manda como ajuste de stock.
      if (before) for (const item of inventory) {
        const diff = (Number(item.quantity) || 0) - before.get(item.id);
        if (diff) this.stockChange(item, { add:diff }, `venta · ${str(line.name, 40)}`);
      }
    }
    if (lines.length) this.push({ t:'sale', id:crypto.randomUUID(), tableId:String(order.tableId || ''), lines });
  }
  stockChange(item, { add, set }, reason) {
    const link = this.maps.items[item.id]; if (!link || !this.admin) return;
    const v = this.remoteQty(link, item, add ?? set); if (v === null) return;
    this.push({ t:'stock', id:crypto.randomUUID(), ing:link.id, ...(add !== undefined ? { add:round(v) } : { set:round(v) }), reason });
  }
  afterAction(action, before) {
    const state = this.room.state, type = action.type;
    const prev = id => before.inventory.find(i => i.id === id);
    if (['inventory.count', 'inventory.update', 'purchase.receive', 'delivery.record', 'inventory.waste'].includes(type)) {
      const absolute = type === 'inventory.count' || type === 'inventory.update';
      const reason = type === 'inventory.count' ? 'recuento' : type === 'inventory.update' ? 'corrección' : type === 'inventory.waste' ? `merma · ${str(action.reason, 30)}` : 'compra';
      for (const item of state.inventory) {
        const old = prev(item.id), link = this.maps.items[item.id]; if (!old || !link) continue;
        const a = Number(old.quantity) || 0, b = Number(item.quantity) || 0;
        if (a !== b) this.stockChange(item, absolute ? { set:b } : { add:b - a }, reason);
        const patch = {};
        if ((Number(old.costPerUnit) || 0) !== (Number(item.costPerUnit) || 0)) { const per = convertQty(1, link.unit, item.costUnit || item.unit || link.unit); if (per !== null) patch.cost_per_unit = round(Number(item.costPerUnit) * per, 4); }
        if ((Number(old.minStock) || 0) !== (Number(item.minStock) || 0)) { const m = this.remoteQty(link, item, Number(item.minStock) || 0); if (m !== null) patch.min_stock = round(m); }
        if (this.admin && Object.keys(patch).length) this.push({ t:'patch', table:'ingredients', id:link.id, patch, label:item.name });
      }
    }
    if (type === 'recipes.update' && this.admin) for (const recipe of state.recipes) {
      const old = before.recipes?.find(r => r.menuItemId === recipe.menuItemId);
      if (JSON.stringify([old?.ingredients, old?.servings]) !== JSON.stringify([recipe.ingredients, recipe.servings])) this.pushRecipe(recipe);
    }
    if (['menu.item.save', 'menu.toggle'].includes(type) && this.admin && this.maps.dishes[action.id]?.id) {
      const item = state.menu.flatMap(c => c.items).find(i => i.id === action.id);
      if (item) this.push({ t:'patch', table:'menu_items', id:this.maps.dishes[action.id].id, patch:{ name:item.name, price:Number(item.price) || 0, available:item.available !== false }, label:item.name });
    }
    // La mesa se cobró entera: la reserva que estaba sentada queda completada.
    if (['order.pay', 'order.pay.partial', 'table.account.close'].includes(type)) for (const [id, seat] of Object.entries(this.cache.seated || {})) {
      if (!before.orders.some(o => o.tableId === seat.tableId) || state.orders.some(o => o.tableId === seat.tableId)) continue;
      const r = this.cache.reservations.find(x => x.id === id);
      delete this.cache.seated[id];
      if (r?.status === 'confirmed') this.changeReservation(r, { status:'completed' }, 'completed', { via:'kouzina' });
      this.cacheDirty = true;
    }
  }
  pushRecipe(recipe) {
    const dish = this.maps.dishes[recipe.menuItemId]?.id; if (!dish) return false;
    const totals = new Map();
    for (const l of recipe.ingredients || []) {
      const link = this.maps.items[l.inventoryId]; if (!link) continue;
      const q = convertQty(l.quantity, l.unit || link.unit, link.unit); if (q === null) continue;
      totals.set(link.id, (totals.get(link.id) || 0) + q / Math.max(1, Number(recipe.servings) || 1));
    }
    if (!totals.size && recipe.ingredients?.length) return false;
    this.push({ t:'recipe', dish, label:recipe.name, lines:[...totals].map(([ingredient_id, quantity]) => ({ ingredient_id, quantity:round(quantity) })) });
    return true;
  }
  changeReservation(r, patch, event, details) {
    Object.assign(r, patch, { updated_at:new Date().toISOString() });
    this.push({ t:'res', id:r.id, patch, event, details, label:r.customer_name });
  }

  // ── Envío ──
  async send(op) {
    const db = this.db, when = new Date(op.at).toISOString();
    if (op.t === 'sale') {
      const table_id = await this.saleTable(op.tableId);
      await db.insertOnce('orders', { id:op.id, table_id, status:'pending_validation', source:'kouzina', customer_note:`TPV Kouzina${op.tableId ? ` · ${op.tableId}` : ''}`, created_at:when });
      const rows = known => op.lines.map(l => ({ id:l.id, order_id:op.id, menu_item_id:!known || known.has(l.dish) ? l.dish : null, name:l.name, unit_price:l.price, quantity:l.qty, options:l.options, created_at:when }));
      try { await db.insertOnce('order_items', rows()); }
      catch (e) {
        if (e.code !== '23503') throw e; // plato borrado en Lovable: la venta se guarda igual, sin receta
        await db.insertOnce('order_items', rows(new Set((await db.all('menu_items', 'select=id')).map(m => m.id))));
      }
      try { await db.req('POST', 'rpc/validate_order', { body:{ _order_id:op.id } }); }
      catch (e) { if (!/ya no está pendiente/.test(e.message)) throw e; }
      await db.patch('orders', op.id, { status:'paid', validated_at:when, sent_at:when, served_at:when, paid_at:when });
    } else if (op.t === 'stock') {
      const tag = `TPV#${op.id.slice(0, 8)}`;
      if (op.tries && (await db.req('GET', `stock_movements?select=id&ingredient_id=eq.${op.ing}&reason=like.*${encodeURIComponent(tag)}&limit=1`)).length) return;
      let change = op.add;
      if (change === undefined) {
        const [row] = await db.req('GET', `ingredients?select=stock&id=eq.${op.ing}`); if (!row) return;
        change = round(op.set - Number(row.stock));
      }
      if (change) await db.req('POST', 'rpc/adjust_stock', { body:{ _ingredient_id:op.ing, _change:change, _reason:`${str(op.reason, 60)} ${tag}` } });
    } else if (op.t === 'patch') {
      await db.patch(op.table, op.id, op.patch);
    } else if (op.t === 'recipe') {
      if (op.lines.length) await db.req('POST', 'recipe_items?on_conflict=menu_item_id,ingredient_id', { body:op.lines.map(l => ({ menu_item_id:op.dish, ...l })), prefer:'resolution=merge-duplicates,return=minimal' });
      await db.req('DELETE', `recipe_items?menu_item_id=eq.${op.dish}${op.lines.length ? `&ingredient_id=not.in.(${op.lines.map(l => l.ingredient_id).join(',')})` : ''}`);
    } else if (op.t === 'res.new') {
      await db.insertOnce('reservations', { ...op.row, created_by:db.userId || null });
      await this.logReservation(op, 'created', { via:'kouzina' });
    } else if (op.t === 'res') {
      await db.patch('reservations', op.id, op.patch);
      await this.logReservation(op, op.event, op.details);
    }
  }
  async logReservation(op, action, details) {
    op.eventId = op.eventId || crypto.randomUUID();
    await this.db.insertOnce('reservation_events', { id:op.eventId, reservation_id:op.id, actor_id:this.db.userId || null, action, details:details || null });
    // Correo de confirmación y recordatorio: los envía la app de Lovable (opcional).
    if (this.cfg.appUrl) try {
      const res = await fetch(`${this.cfg.appUrl}/api/public/kouzina/reservation`, { method:'POST', headers:{ authorization:`Bearer ${this.db.token}`, 'content-type':'application/json' }, body:JSON.stringify({ id:op.id, confirmed:op.t === 'res.new' ? op.row.status === 'confirmed' : op.event === 'confirmed' }), signal:AbortSignal.timeout(15000) });
      const mail = (await res.json().catch(() => ({})))?.email;
      this.status.mail = !res.ok ? `La app de Lovable no pudo enviar el correo (${res.status})` : mail && !mail.sent && !/no tiene email/.test(mail.message) ? `Correo al cliente sin enviar: ${mail.message}` : '';
    } catch (_) { this.status.mail = 'No se pudo avisar a la app de Lovable para enviar el correo'; }
  }
  async saleTable(tableId) {
    const known = this.maps.tables[tableId]?.id || this.maps.tpv;
    if (known) return known;
    const [found] = await this.db.req('GET', 'restaurant_tables?select=id&name=eq.TPV&limit=1');
    if (!found && !this.admin) throw new LinkError(`La mesa ${tableId || 'de recogida'} no existe en Lovable`);
    // Para recoger, barra o mesas que allí no existen: una mesa interna que no se puede reservar.
    this.maps.tpv = found?.id || (await this.db.req('POST', 'restaurant_tables?select=id', { body:{ name:'TPV', seats:1, active:false }, prefer:'return=representation' }))[0].id;
    await this.storage.put('link:maps', this.maps);
    return this.maps.tpv;
  }

  // ── Sincronización ──
  sync({ full = false } = {}) {
    if (!this.active) return Promise.resolve();
    if (this.syncing) return this.syncing;
    const run = this.run(full).finally(() => { if (this.syncing === run) this.syncing = null; });
    return this.syncing = run;
  }
  async run(full) {
    const cfg = this.cfg, st = this.status;
    try {
      while (this.queue.length && this.cfg === cfg) {
        const op = this.queue[0];
        try { await this.send(op); }
        catch (e) {
          op.tries = (op.tries || 0) + 1;
          if (e.retry || e.code === 'auth') { await this.storage.put(op.key, op); throw e; }
          // Rechazo definitivo (p. ej. mesa ya reservada): se aparta para no bloquear el resto.
          st.failures = [{ op, error:e.message, at:Date.now() }, ...(st.failures || [])].slice(0, 100);
          await this.storage.put('link:status', st);
        }
        if (this.cfg !== cfg) return;
        this.queue.shift();
        await this.storage.delete(op.key);
      }
      if (this.cfg !== cfg) return;
      await this.pull(full || Date.now() - st.fullAt > PULL_EVERY_MS - 5000);
      if (this.cfg !== cfg) return;
      Object.assign(st, { error:'', attempts:0, retryAt:0 });
    } catch (e) {
      if (this.cfg !== cfg) return;
      st.attempts = (st.attempts || 0) + 1;
      st.error = e.message || 'Error al sincronizar';
      st.retryAt = Date.now() + (e.code === 'auth' ? 10 * 60 * 1000 : Math.min(MAX_BACKOFF_MS, 10000 * 2 ** Math.min(st.attempts - 1, 4)));
    }
    await this.storage.put('link:status', st);
    this.notify();
  }
  notify() { this.room.broadcastMessage({ type:'reservas', at:Date.now() }); }
  async pull(full) {
    const db = this.db, seq = this.seq, now = Date.now();
    const [settings, tables, reservations, waiting] = await Promise.all([
      db.req('GET', 'restaurant_settings?select=name,capacity,max_party_size,slot_minutes,opening_hours,zones,zone_capacity,table_turn_minutes&id=eq.1'),
      db.all('restaurant_tables', 'select=id,name,zone,seats,active', 'name,id'),
      db.all('reservations', `select=${RES_FIELDS}&reservation_date=gte.${madridDay(now, -1)}&reservation_date=lte.${madridDay(now, DAYS_AHEAD)}`, 'reservation_date,reservation_time,id'),
      db.all('waitlist_entries', `select=id,customer_name,customer_phone,desired_date,desired_time,party_size,zone,notes,status&status=in.(waiting,notified)&desired_date=gte.${madridDay(now)}`, 'desired_date,desired_time,id')
    ]);
    const stock = full ? await Promise.all([
      db.all('menu_items', 'select=id,name,price'), db.all('ingredients', 'select=id,name,unit,stock,min_stock,cost_per_unit'), db.all('recipe_items', 'select=menu_item_id,ingredient_id,quantity')
    ]) : null;
    if (this.db !== db) return;
    // A partir de aquí no hay esperas: lo aplicado es coherente con lo que haya en la cola.
    const c = this.cache;
    c.settings = settings[0] || null; c.tables = tables; c.waitlist = waiting;
    c.reservations = reservations.map(r => ({ ...r, reservation_time:String(r.reservation_time).slice(0, 5) }));
    for (const op of this.queue) {
      if (op.t === 'res.new' && !c.reservations.some(r => r.id === op.id)) c.reservations.push({ ...op.row });
      if (op.t === 'res') { const r = c.reservations.find(x => x.id === op.id); if (r) Object.assign(r, op.patch); }
    }
    for (const id of Object.keys(c.seated)) if (c.reservations.find(r => r.id === id)?.status !== 'confirmed') delete c.seated[id];
    this.status.pulledAt = now;
    this.autoMap(this.maps.tables, this.room.state.tables.map(t => ({ id:t.id, name:t.id })), tables.filter(t => t.name !== 'TPV'));
    const entries = {};
    if (stock) {
      const [dishes, ingredients, recipeRows] = stock;
      c.dishes = dishes; c.recipes = {};
      c.ingredients = ingredients.map(i => ({ id:i.id, name:i.name, unit:i.unit }));
      for (const r of recipeRows) (c.recipes[r.menu_item_id] ||= []).push([r.ingredient_id, Number(r.quantity)]);
      this.autoMap(this.maps.dishes, this.room.state.menu.flatMap(cat => cat.items), dishes);
      this.status.fullAt = now;
      // Con ventas o ajustes todavía sin enviar, las existencias de Lovable están atrasadas.
      if (!this.queue.length && this.seq === seq) { if (this.applyInventory(ingredients, now)) entries.state = this.room.state; }
      else this.status.fullAt = 0;
    }
    Object.assign(entries, { 'link:cache':c, 'link:maps':this.maps });
    await this.storage.put(entries);
    if (entries.state) { this.room.state.updatedAt = now; this.room.broadcast(); this.room.onBackgroundChange?.(); }
  }
  // Empareja por nombre lo que aún no está vinculado. Lo elegido a mano se respeta ({ id:null } = no vincular).
  autoMap(map, locals, remotes) {
    const ids = new Set(remotes.map(r => r.id)), localIds = new Set(locals.map(l => l.id));
    for (const [k, v] of Object.entries(map)) if (!localIds.has(k) || (v.id && !ids.has(v.id))) delete map[k];
    const used = new Set(Object.values(map).map(v => v.id));
    for (const l of locals) if (!map[l.id]) {
      const hit = remotes.find(r => !used.has(r.id) && norm(r.name) === norm(l.name));
      if (hit) { map[l.id] = { id:hit.id }; used.add(hit.id); }
    }
  }
  applyInventory(ingredients, now) {
    const state = this.room.state, map = this.maps.items, before = structuredClone(state.inventory), recipesBefore = JSON.stringify(state.recipes || []);
    const remote = new Map(ingredients.map(i => [i.id, i]));
    for (const [k, v] of Object.entries(map)) if (!remote.has(v.id)) { delete map[k]; if (k.startsWith('lv-')) state.inventory = state.inventory.filter(i => i.id !== k); }
    const linked = new Map(Object.entries(map).map(([k, v]) => [v.id, k]));
    let skipped = 0;
    for (const ing of ingredients) {
      let item = state.inventory.find(i => i.id === linked.get(ing.id));
      if (!item) item = state.inventory.find(i => i.id === `lv-${ing.id}`) || state.inventory.find(i => !map[i.id] && i.kind !== 'bottle' && norm(i.name) === norm(ing.name) && convertQty(1, ing.unit, i.unit) !== null);
      if (!item) {
        if (state.inventory.length >= MAX_INVENTORY) { skipped++; continue; }
        item = { id:`lv-${ing.id}`, name:ing.name, kind:'food', unit:ing.unit, costUnit:ing.unit, quantity:0, costPerUnit:0, minStock:0, supplier:'', yieldPct:100, expiry:'' };
        state.inventory.push(item);
      }
      map[item.id] = { id:ing.id, unit:ing.unit };
      if (item.id.startsWith('lv-')) { item.name = ing.name; }
      const conv = (q, to) => convertQty(q, ing.unit, to);
      const unit = item.unit || ing.unit, costUnit = item.costUnit || unit;
      item.quantity = Math.max(0, round(conv(Number(ing.stock), unit) ?? Number(ing.stock)));
      item.minStock = round(conv(Number(ing.min_stock), unit) ?? Number(ing.min_stock));
      const per = convertQty(1, costUnit, ing.unit);
      if (per !== null) item.costPerUnit = round(Number(ing.cost_per_unit) * per, 4);
    }
    this.status.skipped = skipped;
    const byRemote = new Map(Object.entries(map).map(([k, v]) => [v.id, k]));
    state.recipes = state.recipes || [];
    for (const item of state.menu.flatMap(c => c.items)) {
      const lines = this.cache.recipes[this.maps.dishes[item.id]?.id]; if (!lines?.length) continue;
      let recipe = state.recipes.find(r => r.menuItemId === item.id);
      if (!recipe) { if (state.recipes.length >= 500) break; recipe = { id:`lv-${item.id}`, menuItemId:item.id, name:item.name, servings:1, preparationTime:0, instructions:'', allergenVerified:false, updatedAt:now, ingredients:[] }; state.recipes.push(recipe); }
      const servings = Math.max(1, Number(recipe.servings) || 1);
      // Los ingredientes que solo existen en Kouzina se conservan en la receta.
      const own = (recipe.ingredients || []).filter(l => !map[l.inventoryId]);
      const unitOf = id => { const old = (recipe.ingredients || []).find(l => l.inventoryId === id); return old && convertQty(1, map[id].unit, old.unit) !== null ? old.unit : map[id].unit; };
      recipe.ingredients = [...lines.filter(([id]) => byRemote.has(id)).map(([id, q]) => { const inv = byRemote.get(id), unit = unitOf(inv); return { inventoryId:inv, quantity:round(convertQty(q * servings, map[inv].unit, unit), 4), unit }; }), ...own];
    }
    const changed = JSON.stringify(before) !== JSON.stringify(state.inventory) || recipesBefore !== JSON.stringify(state.recipes);
    if (changed) this.room.addPriceAlerts(priceChanges(before, state.inventory, now, 'Lovable'));
    return changed;
  }

  // ── Alta en Lovable de lo que solo existe en Kouzina ──
  missing() {
    const state = this.room.state;
    return { tables:state.tables.filter(t => !this.maps.tables[t.id]?.id).map(t => ({ id:t.id, name:t.id })),
      dishes:state.menu.flatMap(c => c.items).filter(i => !this.maps.dishes[i.id]?.id).map(i => ({ id:i.id, name:i.name })),
      items:state.inventory.filter(i => !this.maps.items[i.id]).map(i => ({ id:i.id, name:i.name, ok:i.kind !== 'bottle' && Boolean(REMOTE_UNITS[normUnit(i.unit)]) })) };
  }
  async createMissing(kind) {
    if (!this.admin) throw new LinkError('La cuenta de Kouzina necesita ser Administrador en Lovable para crear cosas allí.');
    const state = this.room.state, db = this.db, wanted = new Set(this.missing()[kind].filter(x => x.ok !== false).map(x => x.id));
    const add = async (table, rows) => { for (let i = 0; i < rows.length; i += 200) await db.req('POST', table, { body:rows.slice(i, i + 200), prefer:'return=minimal' }); };
    if (kind === 'tables') await add('restaurant_tables', state.tables.filter(t => wanted.has(t.id)).map(t => ({ name:t.id, zone:t.area || null, seats:4 })));
    if (kind === 'items') {
      const taken = new Set((await db.all('ingredients', 'select=id,name')).map(i => norm(i.name)));
      const rows = state.inventory.filter(i => wanted.has(i.id) && !taken.has(norm(i.name)) && taken.add(norm(i.name))).map(i => {
        const unit = REMOTE_UNITS[normUnit(i.unit)], q = v => round(convertQty(Number(v) || 0, i.unit, unit)), per = convertQty(1, unit, i.costUnit || i.unit);
        return { name:i.name, unit, stock:q(i.quantity), min_stock:q(i.minStock), cost_per_unit:round((Number(i.costPerUnit) || 0) * (per ?? 0), 4) };
      });
      await add('ingredients', rows);
    }
    if (kind === 'dishes') {
      const cats = await db.all('menu_categories', 'select=id,name,position');
      for (const cat of state.menu) {
        const items = cat.items.filter(i => wanted.has(i.id)); if (!items.length) continue;
        let remote = cats.find(c => norm(c.name) === norm(cat.name));
        if (!remote) { [remote] = await db.req('POST', 'menu_categories', { body:{ name:cat.name, position:cats.length + 1 }, prefer:'return=representation' }); cats.push(remote); }
        await add('menu_items', items.map((i, n) => ({ category_id:remote.id, name:i.name, description:i.description || null, price:Number(i.price) || 0, available:i.available !== false, position:n + 1 })));
      }
    }
    await this.syncing; await this.sync({ full:true });
    if (this.status.error) throw new LinkError(this.status.error);
    // Recetas que ya estaban hechas en Kouzina y allí no existen.
    if (kind !== 'tables') {
      this.begin();
      for (const r of this.room.state.recipes || []) { const dish = this.maps.dishes[r.menuItemId]?.id; if (dish && !this.cache.recipes[dish]?.length) this.pushRecipe(r); }
      await this.save(); if (this.queue.length) await this.sync({ full:true });
    }
    return wanted.size;
  }
  async save() {
    const entries = { 'link:cache':this.cache, 'link:maps':this.maps, 'link:status':this.status };
    this.commit(entries);
    await this.storage.put(entries);
    await this.room.scheduleSubmission();
  }

  // ── API ──
  tableName(id) { const local = Object.entries(this.maps.tables).find(([, v]) => v.id === id)?.[0]; return local || this.cache.tables.find(t => t.id === id)?.name || ''; }
  view() {
    const c = this.cache, st = this.status;
    return { linked:true, restaurant:c.settings?.name || '', zones:c.settings?.zones || [], turn:c.settings?.table_turn_minutes || 120, today:madridDay(),
      tables:c.tables.filter(t => t.active).map(t => ({ id:t.id, name:t.name, zone:t.zone, seats:t.seats, local:Object.entries(this.maps.tables).find(([, v]) => v.id === t.id)?.[0] || '' })),
      reservations:[...c.reservations].sort((a, b) => `${a.reservation_date}${a.reservation_time}`.localeCompare(`${b.reservation_date}${b.reservation_time}`)).map(r => ({ ...r, table:this.tableName(r.table_id), seated:c.seated[r.id] || null })),
      waitlist:c.waitlist || [], sync:{ pulledAt:st.pulledAt, error:st.error, pending:this.queue.length, failures:this.failures().filter(f => f.reservation) } };
  }
  failures() {
    return (this.status.failures || []).map(({ op, error, at }) => ({ at, error, reservation:op.t.startsWith('res'),
      what:op.t === 'sale' ? `Venta de ${op.tableId || 'recogida'} (${op.lines.length} líneas)` : op.t.startsWith('res') ? `Reserva de ${op.label}` : op.t === 'stock' ? `Stock: ${op.reason}` : `Cambio en ${op.label || 'la carta'}` }));
  }
  configView() {
    const base = { linked:Boolean(this.cfg), mirrored:this.mirrored, needsPin:this.exposed(), pinSet:Boolean(this.cfg?.pin), preset:{ url:this.room.env?.KOUZINA_LOVABLE_URL || '', key:this.room.env?.KOUZINA_LOVABLE_KEY || '' } };
    if (!this.cfg) return base;
    const state = this.room.state, st = this.status;
    return { ...base, url:this.cfg.url, key:this.cfg.key, email:this.cfg.email, appUrl:this.cfg.appUrl || '', role:this.cfg.role, restaurant:this.cache.settings?.name || '',
      sync:{ pulledAt:st.pulledAt, error:st.error, pending:this.queue.length, mail:st.mail || '', skipped:st.skipped || 0 },
      failures:this.failures(),
      missing:this.missing(),
      dishes:state.menu.flatMap(c => c.items.map(i => ({ id:i.id, name:i.name, remote:this.maps.dishes[i.id]?.id || '', recipe:this.recipeHandled(i.id) }))),
      tables:state.tables.map(t => ({ id:t.id, name:t.id, remote:this.maps.tables[t.id]?.id || '' })),
      remoteDishes:this.cache.dishes.map(d => ({ id:d.id, name:d.name })), remoteTables:this.cache.tables.filter(t => t.name !== 'TPV').map(t => ({ id:t.id, name:t.name })),
      linkedItems:Object.keys(this.maps.items).length };
  }
  // Nube sin contraseña delante: los datos de clientes no se sirven sin un PIN.
  exposed() { return !this.room.env?.KOUZINA_LOCAL && this.room.env?.STAGING_PROTECTED !== 'true'; }
  async pinOk(request) {
    if (!this.cfg?.pin) return !this.cfg || !this.exposed();
    const since = Date.now() - 15 * 60 * 1000;
    this.pinFails = this.pinFails.filter(t => t > since);
    if (this.pinFails.length >= 10) return false;
    const given = String(request.headers.get('x-reservas-pin') || '');
    if (given && await sha256(`${this.cfg.salt}:${given}`) === this.cfg.pin) return true;
    if (given) this.pinFails.push(Date.now());
    return false;
  }
  async connect(b) {
    const old = this.cfg || {};
    const next = { url:normalizeUrl(b.url ?? old.url), key:str(b.key ?? old.key, 2000), email:str(b.email ?? old.email, 200), password:String(b.password || '') || old.password || '', appUrl:b.appUrl === undefined ? old.appUrl || '' : b.appUrl ? normalizeUrl(b.appUrl) : '', pin:old.pin || '', salt:old.salt || crypto.randomUUID() };
    if (!next.url) return json({ error:'La dirección no es válida. Es la que empieza por https:// y termina en .supabase.co' }, 400);
    // La contraseña guardada nunca se envía a otra dirección: si cambia, hay que escribirla de nuevo.
    if (old.url && next.url !== old.url && !b.password) return json({ error:'Al cambiar la dirección, escribe también la contraseña.' }, 400);
    if (b.appUrl && !next.appUrl) return json({ error:'La dirección de la app de Lovable no es válida.' }, 400);
    if (!next.key || !next.email || !next.password) return json({ error:'Faltan la clave pública, el correo o la contraseña.' }, 400);
    if (b.pin !== undefined) {
      const pin = String(b.pin).replace(/\D/g, '');
      if (pin && (pin.length < 6 || pin.length > 12)) return json({ error:'El PIN debe tener entre 6 y 12 cifras.' }, 400);
      if (pin) next.pin = await sha256(`${next.salt}:${pin}`); else if (b.pin !== '') return json({ error:'El PIN solo admite cifras.' }, 400);
    }
    if (this.exposed() && !next.pin) return json({ error:'Esta nube es accesible desde internet. Pon un PIN de al menos 6 cifras para proteger los datos de tus clientes.' }, 400);
    const db = new SupabaseClient(next);
    try {
      await db.login();
      const roles = await db.req('GET', `user_roles?select=role&user_id=eq.${db.userId}`);
      if (!roles.length) return json({ error:'Esa cuenta todavía no tiene acceso. En Lovable, abre Equipo y dale el rol de Administrador.' }, 400);
      next.role = roles.some(r => r.role === 'admin') ? 'admin' : 'staff';
    } catch (e) { return json({ error:e.code === '42P01' || e.code === 'PGRST205' ? 'Ese proyecto no es el de reservas e inventario.' : e.message }, 400); }
    await this.syncing;
    // Otro proyecto: los vínculos y la cola del anterior no valen.
    if (old.url && old.url !== next.url) await this.wipe();
    await this.storage.put('link:config', next);
    await this.load();
    this.status.retryAt = 0;
    await this.sync({ full:true });
    await this.room.scheduleSubmission();
    return json(this.configView());
  }
  async wipe() {
    for (const key of (await this.storage.list({ prefix:'link:' })).keys()) await this.storage.delete(key);
    this.cfg = null; this.db = null; this.queue = []; this.ops = [];
  }

  async handle(request, url) {
    const path = url.pathname.slice('/api/reservas'.length), post = request.method === 'POST';
    if (!(await this.pinOk(request))) return json({ error:this.pinFails.length >= 10 ? 'Demasiados intentos. Espera 15 minutos.' : 'PIN de reservas incorrecto', pin:true }, 401);
    const b = post ? await request.json().catch(() => ({})) : {};
    if (path === '/config') {
      if (this.mirrored && post) return json({ error:'Este local tiene su propio servidor: conéctalo desde el TPV del local.' }, 409);
      if (!post) return json(this.configView());
      if (b.clear === true) { await this.syncing; await this.wipe(); this.notify(); return json(this.configView()); }
      return this.connect(b);
    }
    if (!this.active) return json({ linked:false, mirrored:this.mirrored }, post ? 409 : 200);
    if (path === '' && !post) {
      if (Date.now() - this.status.pulledAt > FRESH_MS && this.status.retryAt < Date.now()) { const job = this.sync(); this.room.ctx.waitUntil?.(job); }
      return json(this.view());
    }
    if (!post) return json({ error:'Not found' }, 404);
    if (path === '/sync') { this.status.retryAt = 0; await this.syncing; await this.sync({ full:true }); await this.room.scheduleSubmission(); return json(this.configView()); }
    if (path === '/retry') {
      const failures = this.status.failures || [];
      this.status.failures = [];
      if (b.discard !== true) { this.begin(); for (const f of [...failures].reverse()) this.push({ ...f.op }); }
      await this.save(); await this.syncing; await this.sync({ full:true });
      return json(this.configView());
    }
    if (path === '/map') {
      const map = { dishes:this.maps.dishes, tables:this.maps.tables }[b.kind];
      const remotes = { dishes:this.cache.dishes, tables:this.cache.tables }[b.kind];
      const id = str(b.id, 80);
      const locals = b.kind === 'tables' ? this.room.state.tables : this.room.state.menu.flatMap(c => c.items);
      if (!map || !locals.some(l => l.id === id)) return json({ error:'Vínculo no válido' }, 400);
      if (b.remote && !remotes.some(r => r.id === b.remote)) return json({ error:'Eso ya no existe en Lovable' }, 400);
      if (b.remote) for (const [k, v] of Object.entries(map)) if (v.id === b.remote) map[k] = { id:null };
      map[id] = { id:b.remote || null };
      await this.save(); await this.syncing; await this.sync({ full:true });
      return json(this.configView());
    }
    if (path === '/create-missing') {
      if (!['tables', 'dishes', 'items'].includes(b.kind)) return json({ error:'Tipo no válido' }, 400);
      try { const created = await this.createMissing(b.kind); return json({ ...this.configView(), created }); } catch (e) { return json({ error:e.message }, 502); }
    }
    if (path === '') return this.reservationAction(b);
    return json({ error:'Not found' }, 404);
  }
  async reservationAction(b) {
    const c = this.cache, turn = c.settings?.table_turn_minutes || 120;
    const clashError = r => { const x = tableClash(c.reservations, r, turn); return x ? `La mesa ${this.tableName(r.table_id)} ya está reservada a las ${x.reservation_time} (${x.customer_name})` : ''; };
    const tableOk = id => id === null || (isUuid(id) && c.tables.some(t => t.id === id));
    this.begin();
    let warnings = [], r;
    if (b.op === 'create') {
      const out = reservationInput(b); if (out.error) return json({ error:out.error }, 400);
      const id = isUuid(b.id) ? b.id : crypto.randomUUID();
      if (c.reservations.some(x => x.id === id)) return json({ ...this.view(), id });
      r = { ...out.r, id, status:b.status === 'pending' ? 'pending' : 'confirmed', channel:['phone', 'whatsapp', 'message', 'manual'].includes(b.channel) ? b.channel : 'manual', table_id:b.table_id || null, ai_flags:[], created_at:new Date().toISOString() };
      if (!tableOk(r.table_id)) return json({ error:'Esa mesa no existe' }, 400);
      const clash = clashError(r); if (clash) return json({ error:clash }, 409);
      warnings = bookingWarnings(c.settings, c.reservations, r);
      if (warnings.length && b.force !== true) return json({ error:warnings.join('. '), confirm:true }, 409);
      c.reservations.push(r);
      this.push({ t:'res.new', id, row:{ ...r }, label:r.customer_name });
    } else {
      r = c.reservations.find(x => x.id === b.id);
      if (!r) return json({ error:'Esa reserva ya no está. Actualiza la lista.' }, 404);
      if (b.op === 'status') {
        if (!RES_STATUS.includes(b.status)) return json({ error:'Estado no válido' }, 400);
        const clash = clashError({ ...r, status:b.status }); if (clash) return json({ error:clash }, 409);
        if (r.status !== b.status) this.changeReservation(r, { status:b.status }, b.status, { via:'kouzina', ...(b.noShow ? { no_show:true } : {}) });
        if (b.status !== 'confirmed') delete c.seated[r.id];
      } else if (b.op === 'table') {
        const id = b.table_id || null; if (!tableOk(id)) return json({ error:'Esa mesa no existe' }, 400);
        const clash = clashError({ ...r, table_id:id }); if (clash) return json({ error:clash }, 409);
        if (r.table_id !== id) this.changeReservation(r, { table_id:id }, 'table_assigned', { table:this.tableName(id) || null, via:'kouzina' });
      } else if (b.op === 'edit') {
        const out = reservationInput(b, r); if (out.error) return json({ error:out.error }, 400);
        const clash = clashError(out.r); if (clash) return json({ error:clash }, 409);
        warnings = bookingWarnings(c.settings, c.reservations, out.r);
        const when = ['reservation_date', 'reservation_time', 'party_size', 'zone'].some(k => out.r[k] !== r[k]);
        if (warnings.length && when && b.force !== true) return json({ error:warnings.join('. '), confirm:true }, 409);
        const patch = Object.fromEntries(Object.entries(out.r).filter(([k, v]) => v !== r[k]));
        if (Object.keys(patch).length) this.changeReservation(r, patch, 'edited', { via:'kouzina' });
      } else if (b.op === 'seat') {
        const table = this.room.state.tables.find(t => t.id === b.tableId); if (!table) return json({ error:'Elige la mesa' }, 400);
        const patch = {};
        if (r.status !== 'confirmed') patch.status = 'confirmed';
        const remote = this.maps.tables[table.id]?.id;
        if (remote && remote !== r.table_id) patch.table_id = remote;
        const clash = clashError({ ...r, ...patch }); if (clash) return json({ error:clash }, 409);
        if (Object.keys(patch).length) this.changeReservation(r, patch, 'table_assigned', { table:table.id, seated:true, via:'kouzina' });
        c.seated[r.id] = { tableId:table.id, at:Date.now() };
      } else return json({ error:'Operación no válida' }, 400);
    }
    await this.save();
    this.notify();
    return json({ ...this.view(), id:r.id });
  }
}
