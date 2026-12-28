// Caja, cortes y libro de ventas (docs/CAJA.md)
//
//  - Libro: todos los cobros, en un archivo por día de trabajo («ventas:2026-12-25»). El
//    estado que ven las pantallas solo lleva los últimos días; los informes salen del libro.
//  - Caja: lo cobrado desde el último corte. Cada cobro lleva el número de su caja, así que
//    el corte no depende de la hora: cerrar a las 2 de la madrugada no parte la noche.
//  - Corte: cierre numerado que ya no cambia («corte:<momento>:<número>»).
//
// El servidor del local y la web ejecutan este mismo archivo. Con servidor del local, manda
// él: la web recibe los días y los cortes tal cual, los suma otra vez con estas mismas
// cuentas y avisa si le falta algo.
import { buildInvoiceLines, vatBreakdown } from './verifactu.js';

export const DAY_START_HOUR = 4;    // el día de trabajo va de 4:00 a 4:00, hora de Madrid
const DAYS_IN_STATE = 3;            // días de cobros que siguen en el estado
const MAX_PAID_IN_STATE = 1000;
const MAX_MOVES = 500;
const MAX_KEYS = 100;               // un Durable Object admite 128 claves por escritura
const PAGE_CHARS = 1.5e6;
const LATE_MS = 7 * 86400000;       // un cobro sin conexión conserva su hora hasta una semana
const LEDGER_ACTIONS = new Set(['order.pay', 'order.pay.partial', 'table.account.close', 'table.cancel', 'order.cancel', 'invoice.fromPaid', 'cash.close']);

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers:{ 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' } });
const cents = n => Math.round((Number(n) || 0) * 100);
const euros = c => c / 100;
const text = (v, max) => String(v ?? '').trim().slice(0, max);
// Importe escrito por una persona: null si no vale.
function money(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 1e6 ? euros(cents(n)) : null;
}
const eur = n => `${Number(n).toFixed(2).replace('.', ',')} €`;

// --- Días y horas -------------------------------------------------------------
const PARTS = new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/Madrid', hourCycle:'h23', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit' });
const hours = new Map();
function madrid(ts) {
  const key = Math.floor((Number(ts) || 0) / 3600000);
  let found = hours.get(key);
  if (!found) {
    const p = Object.fromEntries(PARTS.formatToParts(new Date(key * 3600000)).map(x => [x.type, x.value]));
    found = { day:`${p.year}-${p.month}-${p.day}`, hour:Number(p.hour) % 24 };
    if (hours.size > 5000) hours.clear();
    hours.set(key, found);
  }
  return found;
}
export const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
export function addDays(day, n) { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export const hourOf = ts => madrid(ts).hour;
export const workDay = ts => { const { day, hour } = madrid(ts); return hour < DAY_START_HOUR ? addDays(day, -1) : day; };

// --- Cobros --------------------------------------------------------------------
export const paidKey = p => `${p.id}|${p.paidAt}|${p.part || ''}`;
export const methodClass = m => (/efectivo|cash/i.test(m || '') ? 'efectivo' : /tarjeta|tpv|card|dat[aá]fono/i.test(m || '') ? 'tarjeta' : 'otros');
export const originOf = order => (order.tableId === 'Para recoger' ? 'recogida' : order.source === 'qr' ? 'qr' : 'sala');
// Líneas y origen que se guardan con el cobro. `rateOf(itemId)` → tipo de IVA.
export function paidDetail(orders, rateOf) {
  const lines = orders.flatMap(o => (o.items || []).map(i => ({ itemId:i.itemId, name:String(i.name || '').slice(0, 120), qty:Number(i.qty) || 1, lineTotal:euros(cents(i.lineTotal)), vatRate:rateOf(i.itemId), from:originOf(o) }))).slice(0, 200);
  const main = originOf(orders[0] || {});
  return { origin:main, items:lines.map(({ from, ...line }) => (from === main ? line : { ...line, origin:from })) };
}
// Cobros de versiones sin cortes de caja: se completan con lo que se sabe de ellos.
function upgradePaid(paid) {
  const parts = new Map();
  for (const p of paid) if (p.partial) parts.set(p.id, Math.max(parts.get(p.id) || 0, Number(p.part) || 0));
  for (const p of paid) {
    if (p.partial && p.last === undefined) p.last = Number(p.part) === parts.get(p.id) && (Boolean(p.invoice) || Number(p.part) >= Number(p.parts));
    if (!p.items && p.invoice?.lines) p.items = p.invoice.lines.map(l => ({ itemId:'', name:l.name, qty:l.qty, lineTotal:l.total, vatRate:l.vatRate }));
  }
  return paid;
}
// Lo que guarda el libro: el cobro sin las líneas de la factura, que ya están en la factura.
function toLedger(p) {
  const { invoice, ...rest } = p;
  return invoice ? { ...rest, invoice:{ numSerie:invoice.numSerie, tipo:invoice.tipo, importeTotal:Number(invoice.importeTotal) } } : rest;
}

// --- Informe de ventas ------------------------------------------------------------
// Se le van dando días y suma todo en céntimos: cada desglose da siempre el mismo total. Los
// pagos de una misma cuenta se juntan, y el IVA se calcula igual que en su factura.
export function salesReport({ menu = [], rate = 10 } = {}) {
  const family = new Map(menu.flatMap(cat => (cat.items || []).map(item => [item.id, cat.name])));
  const sum = { cobros:0, total:0, tickets:0 };
  const extra = { descuentos:{ n:0, total:0 }, invitaciones:{ n:0, total:0 }, anulados:{ n:0, total:0 }, sinConexion:{ n:0, total:0 } };
  const by = { metodo:new Map(), origen:new Map(), dia:new Map(), hora:new Map(), producto:new Map(), familia:new Map(), iva:new Map(), factura:new Map() };
  const add = (map, key, base, amounts) => { const row = Object.assign(map.get(key) || {}, base); for (const [k, v] of Object.entries(amounts)) row[k] = (row[k] || 0) + v; map.set(key, row); };
  return {
    add(day, paid = [], voids = []) {
      const closedBy = new Map();
      for (const p of paid) if (!p.partial) for (const id of p.orderIds || []) closedBy.set(id, p.id);
      const sales = new Map();
      for (const p of paid) {
        const c = cents(p.total), kind = methodClass(p.method);
        if (p.courtesy) { extra.invitaciones.n++; extra.invitaciones.total += cents(p.gross); if (!c) continue; }
        sum.cobros++; sum.total += c;
        if (!p.courtesy && Number(p.discountPercent) > 0) { extra.descuentos.n++; extra.descuentos.total += cents(p.gross) - c; }
        if (p.offline) { extra.sinConexion.n++; extra.sinConexion.total += c; }
        if (p.invoice) by.factura.set(p.invoice.numSerie, cents(p.invoice.importeTotal));
        add(by.metodo, p.method, { metodo:p.method, clase:kind }, { cobros:1, total:c });
        add(by.dia, day, { dia:day }, { cobros:1, total:c, efectivo:0, tarjeta:0, otros:0, [kind]:c });
        add(by.hora, hourOf(p.paidAt), { hora:hourOf(p.paidAt) }, { cobros:1, total:c });
        const key = closedBy.get(p.id) || p.id, sale = sales.get(key) || { total:0, main:null, done:false };
        sale.total += c;
        if (!p.partial || p.last) { sale.main = p; sale.done = true; } else sale.main = sale.main || p;
        sales.set(key, sale);
      }
      for (const { total, main, done } of sales.values()) {
        if (done) sum.tickets++;
        const items = main.items || [], fallback = main.origin || (main.tableId === 'Para recoger' ? 'recogida' : 'sin-dato');
        const lines = buildInvoiceLines([{ items }], euros(total), () => rate);
        lines.forEach((line, i) => {
          const item = lines.length === items.length ? items[i] : null, c = cents(line.total), units = done && item ? line.qty : 0;
          const name = item?.name || 'Sin detalle de productos', fam = family.get(item?.itemId) || 'Otros';
          add(by.origen, item?.origin || fallback, { origen:item?.origin || fallback }, { total:c });
          add(by.producto, item?.itemId || name, { id:item?.itemId || '', nombre:name, familia:fam }, { uds:units, total:c });
          add(by.familia, fam, { familia:fam }, { uds:units, total:c });
        });
        for (const v of vatBreakdown(lines)) add(by.iva, v.vatRate, { tipo:v.vatRate }, { base:cents(v.base), cuota:cents(v.cuota), total:cents(v.total) });
      }
      for (const v of voids) { extra.anulados.n++; extra.anulados.total += cents(v.total); }
    },
    result() {
      const inEuros = row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, ['total', 'base', 'cuota', 'efectivo', 'tarjeta', 'otros'].includes(k) ? euros(v) : v]));
      const rows = (map, sort) => [...map.values()].sort(sort).map(inEuros), most = (a, b) => b.total - a.total;
      const series = new Map();
      for (const num of [...by.factura.keys()].sort()) { const serie = num.replace(/-\d+$/, ''), s = series.get(serie) || { serie, n:0, primera:num }; s.n++; s.ultima = num; series.set(serie, s); }
      return {
        total:euros(sum.total), cobros:sum.cobros, tickets:sum.tickets, ticketMedio:sum.tickets ? euros(Math.round(sum.total / sum.tickets)) : 0,
        porMetodo:rows(by.metodo, most), porOrigen:rows(by.origen, most), porFamilia:rows(by.familia, most), productos:rows(by.producto, most),
        porDia:rows(by.dia, (a, b) => (a.dia < b.dia ? -1 : 1)), porHora:rows(by.hora, (a, b) => (a.hora + 24 - DAY_START_HOUR) % 24 - (b.hora + 24 - DAY_START_HOUR) % 24),
        iva:rows(by.iva, (a, b) => a.tipo - b.tipo), ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, inEuros(v)])),
        facturas:{ n:by.factura.size, total:euros([...by.factura.values()].reduce((s, c) => s + c, 0)), series:[...series.values()] }
      };
    }
  };
}

// Efectivo que debería haber en el cajón. `expenses`: gastos pagados en efectivo.
export function expectedCash({ fondo, movs = [], expenses = [], cobros = 0 }) {
  const live = kind => movs.filter(m => m.tipo === kind && !m.anulado).reduce((s, m) => s + cents(m.importe), 0);
  const entradas = live('entrada'), salidas = live('salida'), gastos = expenses.reduce((s, e) => s + cents(e.amount), 0);
  return { fondo:euros(cents(fondo)), cobros:euros(cents(cobros)), entradas:euros(entradas), salidas:euros(salidas), gastos:euros(gastos), esperado:euros(cents(fondo) + cents(cobros) + entradas - salidas - gastos) };
}

const newSession = (n, desde, fondo = null, ultimo = null) => ({ n, desde, fondo, movs:[], dias:[], ultimo });
const sessionUsed = s => Boolean(s && (s.n > 1 || s.dias?.length || s.movs?.length));
// La nube y el local traen cada uno su caja abierta: queda una sola, con el número más alto.
export function joinSessions(local, cloud) {
  if (!cloud || !local) return { ...(cloud || local) };
  const [main, other] = sessionUsed(cloud) && !sessionUsed(local) ? [cloud, local] : [local, cloud];
  if (!sessionUsed(other)) return { ...main, n:Math.max(main.n, other.n) };
  const last = [main.ultimo, other.ultimo].filter(Boolean).sort((a, b) => b.at - a.at)[0] || null;
  return { n:Math.max(main.n, other.n), desde:Math.min(main.desde, other.desde), fondo:main.fondo ?? other.fondo, movs:[...main.movs, ...other.movs].sort((a, b) => a.at - b.at), dias:[...new Set([...main.dias, ...other.dias])].sort(), ultimo:last };
}

const closingRow = (key, c) => ({ clave:key, n:c.n, desde:c.desde, hasta:c.hasta, por:c.por || '', cobros:c.ventas?.cobros || 0, total:c.ventas?.total || 0, efectivo:c.efectivo?.cobros || 0, tarjeta:c.tarjeta?.cobrado || 0, contado:c.efectivo?.contado ?? null, descuadre:c.efectivo?.descuadre ?? null, retirada:c.efectivo?.retirada ?? null });

export class Caja {
  constructor(room) { this.room = room; this.book = { dias:{}, cobros:0, total:0, rev:0 }; this.closings = []; this.seenAt = 0; this.recalled = []; this.begin(); }
  get storage() { return this.room.ctx.storage; }
  get isLocal() { return Boolean(this.room.env?.KOUZINA_LOCAL); }
  // La web de un local con servidor propio: solo guarda lo que él manda.
  get isCopy() { return Boolean(this.room.state.hub?.managed) && !this.isLocal; }

  async load() {
    const { state } = this.room, now = Date.now();
    this.book = (await this.storage.get('libro')) || { dias:{}, cobros:0, total:0, rev:0 };
    this.closings = (await this.storage.get('cortes')) || [];
    this.seenAt = Number(await this.storage.get('hub:visto')) || 0;
    const first = !state.libro;
    if (!first && !this.isLocal) return;
    // Primera vez: los cobros que solo estaban en el estado pasan al libro, y los de hoy a la
    // primera caja. En el local, además, se repasa si un apagón dejó algo a medias.
    if (!this.isCopy && !state.caja) state.caja = newSession(1, now);
    if (first) upgradePaid(state.paid || []);
    if (first && !this.isCopy) this.adoptToday(now);
    const last = state.caja?.ultimo?.clave;
    if (last && !this.closings.some(c => c.clave === last)) { const c = await this.storage.get(last); if (c) this.addClosing(last, c); }
    let entries = await this.merge(state.paid || [], first ? state.voids || [] : []);
    if (!this.isCopy) { state.libro = this.totals(); this.trim(now); }
    entries = { ...entries, state, libro:this.book, cortes:this.closings };
    const keys = Object.keys(entries);
    for (let i = 0; i < keys.length; i += MAX_KEYS) await this.storage.put(Object.fromEntries(keys.slice(i, i + MAX_KEYS).map(k => [k, entries[k]])));
  }
  // Cobros anteriores a los cortes de caja: los del día en curso entran en la caja abierta.
  adoptToday(now) {
    const { state } = this.room, today = workDay(now), session = state.caja;
    for (const p of [...(state.paid || []), ...(state.voids || [])]) {
      const at = p.paidAt || p.at;
      if (p.caja || workDay(at) !== today) continue;
      p.caja = session.n; session.desde = Math.min(session.desde, at); this.touch(at);
    }
  }
  touch(ts) { const s = this.room.state.caja, day = workDay(ts); if (!s.dias.includes(day)) s.dias = [...s.dias, day].sort(); }
  totals() { return { cobros:this.book.cobros, total:this.book.total, cortes:this.closings.length, rev:this.book.rev }; }
  async day(day) { return (await this.storage.get(`ventas:${day}`)) || { cobros:[], anulados:[], rev:0 }; }

  async read(days) { const files = new Map(); for (const d of days) if (!files.has(d)) files.set(d, structuredClone(await this.day(d))); return files; }

  // Añade o actualiza cobros y anulaciones en su día. Devuelve lo que hay que guardar.
  async merge(paid, voids = []) { return this.mergeInto(await this.read([...paid.map(p => workDay(p.paidAt)), ...voids.map(v => workDay(v.at))]), paid, voids); }
  mergeInto(files, paid, voids) {
    const entries = {}, days = new Map(), of = ts => { const d = workDay(ts); if (!days.has(d)) days.set(d, { paid:[], voids:[] }); return days.get(d); };
    for (const p of paid) of(p.paidAt).paid.push(p);
    for (const v of voids) of(v.at).voids.push(v);
    for (const [day, more] of days) {
      const file = files.get(day);
      const upsert = (list, items, keyOf) => {
        const at = new Map(list.map((x, i) => [keyOf(x), i])); let changed = false;
        for (const x of items) {
          const i = at.get(keyOf(x));
          if (i === undefined) { at.set(keyOf(x), list.push(x) - 1); changed = true; }
          else if (JSON.stringify(list[i]) !== JSON.stringify(x)) { list[i] = x; changed = true; }
        }
        return changed;
      };
      const a = upsert(file.cobros, more.paid.map(toLedger), paidKey), b = upsert(file.anulados, more.voids, v => v.id);
      // El índice puede ir por detrás del archivo si se fue la luz entre los dos.
      if (!a && !b && this.book.dias[day]?.[2] === file.rev) continue;
      if (a || b) { file.cobros.sort((x, y) => x.paidAt - y.paidAt); file.rev = (file.rev || 0) + 1; }
      this.index(day, file);
      entries[`ventas:${day}`] = file;
    }
    return entries;
  }
  index(day, file) {
    const [n0 = 0, c0 = 0] = this.book.dias[day] || [];
    const n = file.cobros.length, c = file.cobros.reduce((s, p) => s + cents(p.total), 0);
    this.book.dias[day] = [n, c, file.rev];
    this.book.cobros += n - n0; this.book.total += c - c0; this.book.rev++;
  }
  addClosing(key, closing) {
    this.closings = [...this.closings.filter(c => c.clave !== key), closingRow(key, closing)].sort((a, b) => (a.clave < b.clave ? -1 : 1));
  }
  // El estado viaja entero en cada aviso a las pantallas: solo lleva los últimos días, el
  // último cobro y los pagos a medias de cuentas que siguen abiertas.
  trim(now = Date.now()) {
    const { state } = this.room, from = addDays(workDay(now), 1 - DAYS_IN_STATE), open = new Set((state.orders || []).map(o => o.id));
    state.paid = (state.paid || []).filter((p, i) => i === 0 || (i < MAX_PAID_IN_STATE && workDay(p.paidAt) >= from) || (p.partial && open.has(p.id)));
  }

  // --- Dentro de una acción ------------------------------------------------------
  begin() { this.newPaid = []; this.newVoids = []; this.closing = null; this.undo = null; }
  // Todo lo que hay que leer se lee antes: desde que la acción se aplica hasta que se guarda
  // no se espera a nada, y ningún otro cambio se puede colar en medio.
  async prepare(action, now) {
    const type = action?.type;
    this.files = new Map(); this.preview = null; this.recalled = [];
    if (this.isCopy || !LEDGER_ACTIONS.has(type)) return;
    if (type === 'cash.close') { this.preview = await this.openSummary(); return; }
    let days = [now, this.paidAt(action, now).paidAt];
    if (type === 'invoice.fromPaid') {
      if (isDay(action.day)) this.recalled = await this.recall(String(action.paidId || ''), action.day);
      days = [...this.room.state.paid, ...this.recalled].map(p => p.paidAt);
    }
    this.files = await this.read(days.map(workDay));
  }
  // Factura de un cobro de hace días, que ya no está en el estado: vuelve mientras dura la
  // acción, con los demás pagos de esa cuenta y las líneas de su factura.
  async recall(id, day) {
    if (this.room.state.paid.some(p => p.id === id)) return [];
    const { cobros } = await this.day(day), ids = new Set([id]), found = [];
    for (const p of cobros) if (p.id === id) for (const o of p.orderIds || []) ids.add(o);
    for (const p of cobros.filter(x => ids.has(x.id) || (x.orderIds || []).some(o => ids.has(o)))) {
      const inv = p.invoice && await this.storage.get(`inv:${p.invoice.numSerie}`);
      found.push(inv ? { ...p, invoice:{ numSerie:inv.numSerie, fecha:inv.fecha, tipo:inv.tipo, importeTotal:inv.importeTotal, lines:inv.lines, orderIds:inv.orderIds } } : p);
    }
    return found;
  }
  // Un cobro hecho sin conexión conserva la hora a la que se cobró; entra en la caja abierta.
  paidAt(action, now) {
    const op = action.op ? { op:String(action.op).slice(0, 40) } : {}; // identifica el cobro si se reintenta (worker.js, act)
    if (action.offline !== true) return { paidAt:now, ...op };
    const at = Number(action.at), usable = at > now - LATE_MS && at <= now + 120000; // reloj del dispositivo mal puesto
    return { paidAt:usable ? Math.min(at, now) : now, offline:true, reg:now, ...op };
  }
  pay(record) {
    const { state } = this.room, p = { ...record, ...(state.caja ? { caja:state.caja.n } : {}) };
    if (state.caja) this.touch(p.paidAt);
    state.paid.unshift(p);
    this.newPaid.push(p);
    return p;
  }
  paidChanged(list) { this.newPaid.push(...list); }
  void(record) {
    const { state } = this.room, v = { ...record, ...(state.caja ? { caja:state.caja.n } : {}) };
    if (state.caja) this.touch(v.at);
    state.voids = [v, ...(state.voids || [])].slice(0, 300);
    this.newVoids.push(v);
  }
  // Un gasto en efectivo sale de esta caja, salvo que se apunte con fecha de otro día.
  expense(e) { const s = this.room.state.caja; if (s && e.method === 'cash' && e.date >= workDay(s.desde)) e.caja = s.n; }

  apply(action, now) {
    const { state } = this.room, s = state.caja, por = text(action.por, 40), id = text(action.id, 80) || crypto.randomUUID();
    if (!s) return 'La caja no está disponible';
    if (action.type !== 'cash.close' && s.movs.length >= MAX_MOVES) return 'Demasiados movimientos en esta caja: haz el corte';
    if (s.movs.some(m => m.id === id && action.type !== 'cash.move.void')) return null; // reintento de la misma acción
    switch (action.type) {
      case 'cash.float': {
        const importe = money(action.importe);
        if (importe === null) return 'Escribe el efectivo con el que empieza la caja';
        s.movs.push({ id, tipo:'fondo', importe, antes:s.fondo, por, at:now });
        s.fondo = importe;
        return null;
      }
      case 'cash.move': {
        const importe = money(action.importe), concepto = text(action.concepto, 80);
        if (!['entrada', 'salida'].includes(action.tipo)) return 'Elige entrada o salida';
        if (!importe) return 'Escribe el importe';
        if (!concepto) return 'Escribe el motivo';
        s.movs.push({ id, tipo:action.tipo, importe, concepto, por, at:now });
        return null;
      }
      case 'cash.move.void': {
        const m = s.movs.find(x => x.id === id && ['entrada', 'salida'].includes(x.tipo));
        if (!m) return 'Ese movimiento ya no está en la caja abierta';
        m.anulado = m.anulado || { por, at:now };
        return null;
      }
      case 'cash.drawer': s.movs.push({ id, tipo:'cajon', por, at:now }); return null;
      case 'cash.close': return this.close(action, por, now);
      default: return 'Unsupported action';
    }
  }
  close(action, por, now) {
    const { state } = this.room, s = state.caja, r = this.preview;
    if (!r) return 'La caja no está disponible';
    if (Number(action.n) !== s.n) return 'Ese corte ya está hecho desde otro dispositivo';
    if (!r.ventas.cobros && !r.ventas.invitaciones.n && !r.ventas.anulados.n && !r.movs.length && !r.gastos.length) return 'No hay cobros ni movimientos desde el último corte';
    if (cents(action.esperado) !== cents(r.efectivo.esperado)) return `La caja ha cambiado mientras contabas: ahora debe haber ${eur(r.efectivo.esperado)} en efectivo. Revísalo y vuelve a confirmar`;
    const contado = money(action.contado), datafono = money(action.datafono);
    if ((contado === null && ![null, undefined, ''].includes(action.contado)) || (datafono === null && ![null, undefined, ''].includes(action.datafono))) return 'Revisa los importes';
    const hay = contado ?? r.efectivo.esperado, queda = money(action.fondoSiguiente) ?? Math.max(0, Math.min(hay, s.fondo || 0));
    if (cents(queda) > Math.max(0, cents(hay))) return `No pueden quedar ${eur(queda)} en el cajón: solo hay ${eur(hay)}`;
    const diff = (a, b) => (a === null ? null : euros(cents(a) - cents(b)));
    const billetes = action.billetes && typeof action.billetes === 'object' ? Object.fromEntries(Object.entries(action.billetes).slice(0, 20).map(([k, v]) => [String(Number(k) || 0), Math.max(0, Math.min(10000, Math.round(Number(v) || 0)))]).filter(([k, v]) => Number(k) > 0 && v)) : null;
    const closing = {
      n:s.n, desde:s.desde, hasta:now, por, nota:text(action.nota, 300),
      efectivo:{ ...r.efectivo, contado, descuadre:diff(contado, r.efectivo.esperado), retirada:euros(Math.max(0, cents(hay) - cents(queda))), fondoSiguiente:queda, ...(billetes && Object.keys(billetes).length ? { billetes } : {}) },
      tarjeta:{ cobrado:r.tarjeta, datafono, descuadre:diff(datafono, r.tarjeta) },
      ventas:r.ventas, movs:r.movs, gastos:r.gastos, abiertas:r.abiertas, tardios:r.tardios
    };
    const key = `corte:${String(now).padStart(13, '0')}:${s.n}`;
    this.closing = { key, value:closing };
    state.caja = newSession(s.n + 1, now, queda, { clave:key, n:s.n, at:now, total:closing.ventas.total, descuadre:closing.efectivo.descuadre });
    return null;
  }
  // Lo de la acción pasa al libro. El corte va delante del estado: si se va la luz a media
  // escritura en el disco del local, al arrancar se termina (load).
  commit(entries) {
    const { state } = this.room, { closing } = this;
    this.undo = { book:structuredClone(this.book), closings:this.closings };
    if (this.isCopy) return entries;
    const extra = this.mergeInto(this.files, this.newPaid, this.newVoids);
    if (closing) this.addClosing(closing.key, closing.value);
    if (!closing && !Object.keys(extra).length) return entries;
    state.libro = this.totals();
    this.trim();
    return { ...(closing ? { [closing.key]:closing.value } : {}), ...entries, ...extra, libro:this.book, ...(closing ? { cortes:this.closings } : {}) };
  }
  // No se ha podido guardar (disco lleno): el libro vuelve a como estaba.
  rollback() { if (this.undo) Object.assign(this, this.undo); }

  // --- Consultas -------------------------------------------------------------------
  report() { const { state } = this.room; return salesReport({ menu:state.menu, rate:state.fiscal?.defaultVatRate ?? 10 }); }
  // La caja abierta: cobrado, efectivo que debería haber y lo que falta por cobrar.
  async openSummary() {
    const { state } = this.room, s = state.caja, report = this.report(), late = { n:0, total:0 };
    for (const day of s.dias) {
      const file = await this.day(day), mine = file.cobros.filter(p => p.caja === s.n);
      report.add(day, mine, file.anulados.filter(v => v.caja === s.n));
      for (const p of mine) if (p.paidAt < s.desde && p.offline) { late.n++; late.total += cents(p.total); }
    }
    const ventas = report.result(), of = kind => euros(ventas.porMetodo.filter(m => m.clase === kind).reduce((t, m) => t + cents(m.total), 0));
    const gastos = (state.expenses || []).filter(e => e.caja === s.n && e.method === 'cash');
    const open = state.orders || [];
    return {
      n:s.n, desde:s.desde, fondo:s.fondo, ultimo:s.ultimo, ventas, movs:s.movs,
      gastos:gastos.map(e => ({ concepto:e.concept, proveedor:e.supplier, importe:e.amount, at:e.createdAt })),
      efectivo:expectedCash({ fondo:s.fondo, movs:s.movs, expenses:gastos, cobros:of('efectivo') }), tarjeta:of('tarjeta'), otros:of('otros'),
      abiertas:{ mesas:new Set(open.map(o => (o.tableId === 'Para recoger' ? o.id : o.tableId))).size, total:euros(open.reduce((t, o) => t + cents(o.remainingTotal ?? o.total), 0)) },
      tardios:{ n:late.n, total:euros(late.total) }
    };
  }
  // `before`: periodo con el que se compara; si no llega, los días justo anteriores. El día que
  // toca comparar con hoy se cuenta solo hasta la hora que es ahora.
  async sales(from, to, before = null) {
    const report = this.report(), now = Date.now(), today = workDay(now), gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
    for (const day of Object.keys(this.book.dias).filter(d => d >= from && d <= to).sort()) { const file = await this.day(day); report.add(day, file.cobros, file.anulados); }
    const { desde, hasta } = before || { desde:addDays(from, -gap(from, to) - 1), hasta:addDays(from, -1) }, old = { total:0, cobros:0 };
    const open = from <= today && to >= today, same = open ? addDays(hasta, -gap(today, to)) : hasta;
    for (const [day, [n, c]] of Object.entries(this.book.dias)) {
      if (day < desde || day > same) continue;
      if (!open || day < same) { old.total += c; old.cobros += n; continue; }
      const limit = now - gap(same, today) * 86400000;
      for (const p of (await this.day(day)).cobros) if (p.paidAt <= limit) { old.total += cents(p.total); old.cobros++; }
    }
    return { desde:from, hasta:to, hoy:today, ...report.result(), anterior:{ desde, hasta:same, total:euros(old.total), cobros:old.cobros, aEstaHora:open, parcial:!(Object.keys(this.book.dias).sort()[0] <= desde) }, cortes:this.closings.filter(c => workDay(c.hasta) >= from && workDay(c.hasta) <= to).reverse(), copia:this.copyStatus() };
  }
  // El estado con los cobros de muchos días, para Zina, los márgenes y el asistente.
  async stateWithSales(days) {
    const from = addDays(workDay(Date.now()), 1 - days), paid = [];
    for (const day of Object.keys(this.book.dias).filter(d => d >= from).sort()) paid.push(...(await this.day(day)).cobros);
    return { ...this.room.state, paid:paid.reverse() };
  }
  // De 60 en 60, del más nuevo al más antiguo.
  closingsBefore(key) { const rows = this.closings.filter(c => c.clave < key); return { cortes:rows.slice(-60).reverse(), mas:rows.length > 60 }; }
  // ¿Esta web tiene todo lo que tiene el ordenador del local?
  copyStatus() {
    const { state } = this.room;
    if (this.isLocal) return { tipo:'local', ...(this.cloud?.() || {}) };
    if (!this.isCopy) return { tipo:'web' };
    const mine = this.totals(), theirs = state.libro;
    return { tipo:'copia', visto:Math.max(this.seenAt, state.hub.lastSnapshotAt || 0), version:state.hub.version || '', sinCaja:!state.caja, ...(theirs ? { faltan:theirs.cobros - mine.cobros, importe:euros(theirs.total - mine.total), cortes:theirs.cortes - mine.cortes } : { faltan:0, importe:0, cortes:0 }) };
  }

  async handle(request, url) {
    if (request.method !== 'GET') return json({ error:'Method not allowed' }, 405);
    const q = url.searchParams, today = workDay(Date.now());
    if (url.pathname === '/api/caja') return json({ caja:this.room.state.caja ? await this.openSummary() : null, ...this.closingsBefore('~'), copia:this.copyStatus() });
    if (url.pathname === '/api/caja/cortes') return json(this.closingsBefore(q.get('antes') || '~'));
    if (url.pathname === '/api/caja/corte') {
      const key = q.get('clave') || '', closing = /^corte:\d{13}:\d+$/.test(key) ? await this.storage.get(key) : null;
      return closing ? json({ clave:key, corte:closing }) : json({ error:'Ese corte no está en este servidor' }, 404);
    }
    if (url.pathname === '/api/ventas') {
      const from = isDay(q.get('desde')) ? q.get('desde') : today, to = isDay(q.get('hasta')) ? q.get('hasta') : from;
      if (to < from || to > addDays(from, 400)) return json({ error:'Elige un periodo de un año como mucho' }, 400);
      const desde = q.get('antesDesde'), hasta = q.get('antesHasta');
      return json(await this.sales(from, to, isDay(desde) && isDay(hasta) && desde <= hasta ? { desde, hasta } : null));
    }
    if (url.pathname === '/api/ventas/cobros') {
      const day = isDay(q.get('dia')) ? q.get('dia') : today, file = await this.day(day);
      return json({ dia:day, cobros:[...file.cobros].reverse(), anulados:[...file.anulados].reverse() });
    }
    return json({ error:'Not found' }, 404);
  }

  // --- Copia del local en la nube ------------------------------------------------------
  // El local llama cada pocos segundos: se apunta de vez en cuando, para saber desde cuándo
  // falta si se queda sin internet.
  async seen(now = Date.now()) {
    const save = now - this.seenAt > 5 * 60000;
    this.seenAt = now;
    if (save) await this.storage.put('hub:visto', now);
  }
  indexOf() { return { dias:this.book.dias, cortes:this.closings.map(c => c.clave) }; }
  // Qué días y cortes de los del local no están aquí o están distintos.
  missing({ dias = {}, cortes = [] } = {}) {
    const known = new Set(this.closings.map(c => c.clave));
    return [...Object.keys(dias).filter(d => isDay(d) && JSON.stringify(dias[d]) !== JSON.stringify(this.book.dias[d])).map(d => `ventas:${d}`), ...cortes.filter(k => !known.has(k))].sort().reverse();
  }
  // Guarda días y cortes que llegan del otro lado. Un cobro que ya estaba aquí nunca se borra.
  // `joining`: el resultado mezcla los dos lados, así que es una revisión nueva del día.
  async receive(values, joining = false) {
    const entries = {};
    for (const [key, value] of Object.entries(values || {})) {
      const day = /^ventas:(.+)$/.exec(key)?.[1];
      if (isDay(day) && Array.isArray(value?.cobros)) {
        const file = await this.day(day), keys = new Set(value.cobros.map(paidKey)), ids = new Set((value.anulados || []).map(v => v.id)), rev = Number(value.rev) || 1;
        const next = { cobros:[...value.cobros, ...file.cobros.filter(p => !keys.has(paidKey(p)))].sort((a, b) => a.paidAt - b.paidAt), anulados:[...(value.anulados || []), ...file.anulados.filter(v => !ids.has(v.id))], rev:joining ? Math.max(rev, file.rev || 0) + 1 : rev };
        this.index(day, next);
        entries[key] = next;
      } else if (/^corte:\d{13}:\d+$/.test(key) && value?.n) { this.addClosing(key, value); entries[key] = value; }
    }
    if (Object.keys(entries).length) await this.storage.put({ ...entries, libro:this.book, cortes:this.closings });
  }
  // Alta del servidor del local: junta lo suyo con lo de la nube. Las cajas abiertas de los
  // dos lados quedan en una, y sus cobros pasan a llevar ese número.
  //   values: libro de la nube · join(local, nube): cómo se junta el resto del estado
  async adopt(values, cloud, join) {
    const local = this.room.state, session = joinSessions(local.caja, cloud.caja);
    const retag = (side, list) => (list || []).map(x => (side.caja && x.caja === side.caja.n ? { ...x, caja:session.n } : x));
    const file = (side, f) => ({ ...f, cobros:retag(side, f.cobros), anulados:retag(side, f.anulados) });
    const ready = side => ({ ...side, paid:retag(side, upgradePaid(side.paid || [])), voids:retag(side, side.voids), expenses:retag(side, side.expenses) });
    const mine = {};
    for (const day of local.caja.dias) mine[`ventas:${day}`] = file(local, await this.day(day));
    await this.receive(mine, true);
    await this.receive(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.cobros ? file(cloud, v) : v])), true);
    const state = this.room.state = { ...join(ready(local), ready(cloud)), caja:session };
    if (!cloud.caja) this.adoptToday(Date.now()); // nube sin cortes de caja: sus cobros de hoy entran en la caja abierta
    await this.storage.put({ ...(await this.merge(state.paid, state.voids)), libro:this.book });
    // Una cuenta cobrada en un lado, aunque sea hace días, no vuelve a salir abierta por el otro.
    const open = new Set(state.orders.map(o => o.id));
    for (const day of open.size ? Object.keys(this.book.dias) : []) for (const p of (await this.day(day)).cobros) if (!p.partial || p.last) for (const id of [p.id, ...(p.orderIds || [])]) open.delete(id);
    state.orders = state.orders.filter(o => open.has(o.id));
    state.libro = this.totals();
    this.trim();
    return state;
  }
  // Una página del libro, para el servidor del local que se da de alta.
  async page(after = '') {
    const keys = [...Object.keys(this.book.dias).map(d => `ventas:${d}`), ...this.closings.map(c => c.clave)].sort().filter(k => k > after), claves = {};
    let size = 0, last = '';
    for (const key of keys) {
      if (size > PAGE_CHARS || Object.keys(claves).length >= MAX_KEYS) return { claves, sigue:last };
      const value = await this.storage.get(key);
      last = key;
      if (value) { claves[key] = value; size += JSON.stringify(value).length; }
    }
    return { claves, sigue:'' };
  }
  async handleHub(request, url) {
    if (request.method === 'GET') return json(await this.page(url.searchParams.get('despues') || ''));
    let body; try { body = await request.json(); } catch (_) { return json({ error:'Invalid JSON' }, 400); }
    if (request.method === 'POST') return json({ faltan:this.missing(body.indice), libro:this.totals() });
    if (request.method !== 'PUT') return json({ error:'Method not allowed' }, 405);
    await this.receive(Object.fromEntries(Object.entries(body.claves || {}).slice(0, MAX_KEYS)));
    this.room.broadcast(); // las pantallas abiertas en la web vuelven a pedir sus cuentas
    return json({ ok:true, libro:this.totals() });
  }
  // Un servidor del local sin cortes de caja (hasta la 2.1) solo manda el estado: sus cobros
  // se guardan igual en el libro, mirando solo los días que han cambiado.
  async absorb(state) {
    const days = new Map();
    for (const p of state.paid || []) { const d = workDay(p.paidAt), row = days.get(d) || [0, 0]; row[0]++; row[1] += cents(p.total); days.set(d, row); }
    const today = workDay(Date.now()), changed = d => { const [n, c] = this.book.dias[d] || []; const row = days.get(d); return d === today || !row || row[0] !== n || row[1] !== c; };
    const entries = await this.merge(upgradePaid(state.paid || []).filter(p => changed(workDay(p.paidAt))), (state.voids || []).filter(v => workDay(v.at) === today));
    this.trim();
    return Object.keys(entries).length ? { ...entries, libro:this.book } : entries;
  }
}
