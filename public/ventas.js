// Kouzina Hub · Caja, cortes y ventas (ver docs/CAJA.md).
//  - Cocina y caja: la caja abierta, las entradas y salidas de dinero y el corte.
//  - Owner, Informes: Ventas y Cortes de caja.
// Las cuentas las hace el servidor (src/caja.js); aquí solo se piden y se enseñan. Por eso la
// web y el ordenador del local dan siempre las mismas cifras.
(() => {
  'use strict';
  let ctx = null;
  let box = null, boxKey = '', boxError = '';            // GET /api/caja
  let older = [], more = false;                          // cortes de antes de los 60 últimos
  let report = null, reportKey = '', reportError = '';   // GET /api/ventas
  let payments = null;                                   // cobros del día, cuando se mira un solo día
  let range = null, back = null;                         // periodo elegido, y al que se vuelve desde un día
  let form = null, shown = null;                         // corte a medio rellenar · corte abierto en pantalla
  let turn = 0, timer = null, typing = null, busy = false;
  const open = { paid:false, products:false, units:false, day:false, cuts:false };
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = v => ctx.esc(v), money = v => ctx.money(v);
  const newId = () => crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const percent = (part, whole) => (whole ? `${Math.round(part / whole * 100)} %` : '');
  const sum = (rows, key) => Math.round(rows.reduce((s, r) => s + Number(r[key] || 0) * 100, 0)) / 100;

  // ── Fechas. El día de trabajo va de 4:00 a 4:00, hora de Madrid, como en el servidor ──
  const DAY_START = 4, HOUR = 3600000, TZ = 'Europe/Madrid';
  const PARTS = new Intl.DateTimeFormat('en-CA', { timeZone:TZ, hourCycle:'h23', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit' });
  const madrid = ts => { const p = Object.fromEntries(PARTS.formatToParts(new Date(ts)).map(x => [x.type, x.value])); return { day:`${p.year}-${p.month}-${p.day}`, hour:Number(p.hour) % 24 }; };
  const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);
  const workDay = (ts = Date.now()) => { const { day, hour } = madrid(ts); return hour < DAY_START ? addDays(day, -1) : day; };
  let started = { hour:0, at:0 };
  // Momento en que empezó el día de trabajo.
  function dayStart(now = Date.now()) {
    const hour = Math.floor(now / HOUR);
    if (started.hour !== hour) { const day = workDay(now); let at = hour * HOUR; while (workDay(at - 1) === day) at -= HOUR; started = { hour, at }; }
    return started.at;
  }
  const date = (day, options) => new Date(`${day}T12:00:00Z`).toLocaleDateString('es-ES', { timeZone:'UTC', ...options });
  const shortDay = day => date(day, { weekday:'short', day:'numeric', month:'short' }).replace(',', '');
  const hour = ts => new Date(ts).toLocaleTimeString('es-ES', { timeZone:TZ, hour:'2-digit', minute:'2-digit' });
  const stamp = ts => `${shortDay(madrid(ts).day)}, ${hour(ts)}`;
  function since(ts) {
    const { day } = madrid(ts), today = madrid(Date.now()).day;
    return `${day === today ? 'hoy' : day === addDays(today, -1) ? 'ayer' : `el ${date(day, { weekday:'long', day:'numeric', month:'long' }).replace(',', '')}`} a las ${hour(ts)}`;
  }
  const ago = ts => { const m = Math.floor((Date.now() - ts) / 60000); return !ts ? 'nunca' : m < 1 ? 'hace un momento' : m < 60 ? `hace ${m} min` : since(ts); };
  function span(from, to) {
    const year = to.slice(0, 4) === workDay().slice(0, 4) ? {} : { year:'numeric' };
    if (from === to) return date(from, { weekday:'short', day:'numeric', month:'short', ...year }).replace(',', '');
    if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8))}–${date(to, { day:'numeric', month:'short', ...year })}`;
    return `${date(from, { day:'numeric', month:'short' })} – ${date(to, { day:'numeric', month:'short', ...year })}`;
  }

  // ── Números escritos a mano: «12,50», «1.234,50», «12.50» o «12,50 €». null = vacío, NaN = no vale ──
  function parseNumber(value, decimals = 6) {
    let t = String(value ?? '').replace(/[\s€]/g, '');
    if (!t) return null;
    if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    else if (t.includes(',')) t = t.replace(',', '.');
    else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    return /^(\d+\.?\d*|\.\d+)$/.test(t) && (t.split('.')[1] || '').length <= decimals ? Number(t) : NaN;
  }
  const parseMoney = value => parseNumber(value, 2);
  const plain = n => Number(n || 0).toFixed(2).replace('.', ',');

  // ── Servidor ──
  async function call(path, params = {}) {
    let res;
    try { res = await fetch(`/api/${path}?${new URLSearchParams({ shop:ctx.shop, ...params })}`, { cache:'no-store' }); }
    catch (_) { throw new Error('Sin conexión con el servidor de Kouzina.'); }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error && out.error !== 'Not found' ? out.error : `El servidor no ha podido responder (${res.status}).`);
    return out;
  }
  // La caja no se guarda para después: si no hay servidor, se dice. Repetir una acción no la
  // apunta dos veces (lleva siempre el mismo identificador).
  async function send(action) {
    let res;
    try { res = await fetch(`/api/action?shop=${encodeURIComponent(ctx.shop)}`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(action) }); }
    catch (_) { throw new Error('No hay conexión con el servidor de Kouzina. Vuelve a intentarlo: no se apuntará dos veces.'); }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `El servidor no ha podido responder (${res.status}).`);
    if (out.state) ctx.applyState(out.state);
    return out;
  }

  // ── Cuándo se vuelve a pedir: al cambiar un cobro, un movimiento, un gasto o la copia ──
  const views = ['kitchen', 'sales', 'closings'];
  const changes = () => { const s = ctx.getState(); return JSON.stringify([s.libro, s.caja, s.hub?.lastSnapshotAt, (s.expenses || []).length]); };
  const editing = () => Boolean(form && $('[data-caja-form]'));
  function refresh(force = false) {
    if (!ctx || (!views.includes(ctx.currentView()) && !editing())) return;
    clearTimeout(timer);
    timer = setTimeout(() => load(force), force ? 0 : 200);
  }
  async function load(force = false) {
    const view = ctx.currentView(), mine = ++turn;
    if (view !== 'sales' || editing()) await loadBox(force, mine);
    if (view === 'sales' && mine === turn) await loadReport(force, mine);
    // Mientras se sube o llega la copia del local, se mira más a menudo.
    const copy = view === 'sales' ? report?.copia : box?.copia;
    if (mine === turn && views.includes(ctx.currentView()) && copy && (copy.faltan || copy.importe || copy.cortes)) { clearTimeout(timer); timer = setTimeout(() => load(true), 5000); }
  }
  async function loadBox(force, mine) {
    const key = changes();
    if (!force && box && !boxError && key === boxKey) return;
    try {
      const next = await call('caja');
      if (mine !== turn) return;
      if (box?.cortes[0]?.clave !== next.cortes[0]?.clave) { older = []; more = next.mas; }
      box = { ...next, at:Date.now() }; boxKey = key; boxError = '';
    } catch (e) { if (mine !== turn) return; boxError = e.message; }
    paintBox(); paintClosings(); paintForm();
  }
  async function loadReport(force, mine) {
    if (range.preset) range = preset(range.preset); // a las 4:00 «hoy» pasa a ser otro día
    const key = JSON.stringify([changes(), range]);
    if (!force && report && !reportError && key === reportKey) return;
    $('#ventasDatos')?.classList.add('is-loading');
    try {
      const [next, day] = await Promise.all([
        call('ventas', { desde:range.desde, hasta:range.hasta, ...(range.antes ? { antesDesde:range.antes[0], antesHasta:range.antes[1] } : {}) }),
        range.desde === range.hasta ? call('ventas/cobros', { dia:range.desde }) : null
      ]);
      if (mine !== turn) return;
      report = { ...next, at:Date.now() }; payments = day; reportKey = key; reportError = '';
    } catch (e) { if (mine !== turn) return; reportError = e.message; }
    paintSales();
  }

  // ── Piezas ──
  // Cambia una zona solo si su contenido es otro, y deja abiertos los desplegables que lo estaban.
  function paint(el, html) {
    if (!el || el.kouzinaHtml === html) return;
    const opened = $$('details', el).map(d => d.open);
    el.innerHTML = el.kouzinaHtml = html;
    $$('details', el).forEach((d, i) => { if (opened[i]) d.open = true; });
  }
  const note = (html, tone = '') => `<div class="inline-note caja-note ${tone === true ? 'is-warn' : tone}"><span>${html}</span></div>`;
  const tile = (label, value, hint = '') => `<div class="summary-card caja-tile"><div><span>${label}</span><strong>${value}</strong>${hint ? `<small>${hint}</small>` : ''}</div></div>`;
  const row = (label, value, strong = false) => `<div class="detail-row ${strong ? 'is-strong' : ''}"><span>${label}</span><strong>${value}</strong></div>`;
  const modalHead = (title, intro) => `<div class="modal-head"><div><h2>${title}</h2><p>${intro}</p></div><button class="icon-close" data-action="close-modal" aria-label="Cerrar">×</button></div>`;
  const field = (id, label, attrs = '') => `<div class="form-field"><label for="${id}">${label}</label><input id="${id}" autocomplete="off" ${attrs}></div>`;
  const amount = (id, label, value = '') => field(id, label, `inputmode="decimal" placeholder="0,00" value="${esc(value)}"`);
  const personKey = () => `kouzina:${ctx.shop}:caja-por`;
  const person = () => { try { return localStorage.getItem(personKey()) || ''; } catch (_) { return ''; } };
  const personField = () => field('cajaPor', 'Hecho por', `maxlength="40" placeholder="Tu nombre" value="${esc(person())}"`);
  function readPerson() { const name = $('#cajaPor')?.value.trim() || ''; try { localStorage.setItem(personKey(), name); } catch (_) {} return name; }
  const gapText = n => (n === null || n === undefined ? 'Sin contar' : n === 0 ? 'Cuadra' : n < 0 ? `Faltan ${money(-n)}` : `Sobran ${money(n)}`);
  const gapClass = n => (n === null || n === undefined ? '' : n === 0 ? 'is-ok' : n < 0 ? 'is-alert' : 'is-review');
  const gapPill = n => `<span class="management-status ${gapClass(n)}">${gapText(n)}</span>`;

  // ¿Tienen lo mismo la web y el ordenador del local? En Informes se dice también si no están enlazados.
  const LINK = 'Configuración › Hardware e impresoras › Conexión con la nube y AEAT';
  function syncNote(c, unlinked = false) {
    if (!c) return '';
    if (c.tipo === 'web') return unlinked ? note(`<strong>Aquí salen los cobros hechos en la web.</strong> Si también cobras en el ordenador del local, enlázalo para verlos juntos. Se hace en ese ordenador: ${LINK}.`) : '';
    if (c.tipo === 'local' && !c.nube) return unlinked ? note(`<strong>El ordenador del local no está enlazado con la web.</strong> Estas ventas y cortes solo se ven en el local. Se enlaza en ese ordenador: ${LINK}.`) : '';
    const missing = [c.faltan || c.importe ? `${plural(Math.abs(c.faltan), 'cobro', 'cobros')} (${money(Math.abs(c.importe))})` : '', c.cortes ? plural(Math.abs(c.cortes), 'corte de caja', 'cortes de caja') : ''].filter(Boolean).join(' y ');
    if (c.tipo === 'local') {
      if (c.webAntigua) return note('<strong>La web todavía no guarda ventas ni cortes.</strong> Hay que publicar en ella la versión nueva. En el ordenador del local está todo.', true);
      if (missing) return note(`<strong>Falta por subir a la web:</strong> ${missing}. ${c.conectada ? 'Se está subiendo solo.' : 'Se subirá solo cuando vuelva internet.'}`, !c.conectada);
      if (!c.conectada) return note('<strong>Sin conexión con la web.</strong> Aquí está todo y se subirá solo cuando vuelva internet.');
      return note(`✓ La web tiene lo mismo que el ordenador del local. Comprobado ${ago(c.visto)}.`, 'is-ok');
    }
    if (c.sinCaja) return note('El ordenador del local lleva una versión sin cortes de caja. Actualízalo para ver aquí la caja y los cortes.', true);
    if (missing) return note(`<strong>Todavía no ha llegado del local:</strong> ${missing}. Último aviso del local: ${ago(c.visto)}. Llega solo en cuanto el local tenga internet.`, true);
    if (Date.now() - c.visto > 10 * 60000) return note(`<strong>El local no da señales desde ${since(c.visto)}.</strong> Lo que haya cobrado después todavía no está aquí.`, true);
    return note(`✓ Cuadra con el ordenador del local. Última copia ${ago(c.visto)}.`, 'is-ok');
  }

  // ── Cocina y caja: la caja abierta ──
  const boxBlock = (compact = false) => `<section class="area-block" id="cajaBlock" ${compact ? 'data-compact' : ''}>${boxInner(compact)}</section>`;
  function paintBox() { const el = $('#cajaBlock'); if (el) paint(el, boxInner('compact' in el.dataset)); }
  function unpaid() {
    const orders = ctx.getState().orders || [];
    return { mesas:new Set(orders.map(o => (o.tableId === 'Para recoger' ? o.id : o.tableId))).size, total:orders.reduce((s, o) => s + Math.round(Number(o.remainingTotal ?? o.total ?? 0) * 100), 0) / 100 };
  }
  // Cobros de este aparato que el servidor no admitió al volver la conexión.
  function refusedNote() {
    const list = ctx.refused();
    if (!list.length) return '';
    const which = list.map(p => `${esc(p.mesa || 'Para recoger')}, ${money(p.importe)} (${esc(p.method || 'cobro')}, ${stamp(p.at)})`).join(' · ');
    return note(`<strong>${list.length === 1 ? 'Un cobro hecho aquí sin conexión no se ha' : `${list.length} cobros hechos aquí sin conexión no se han`} podido apuntar:</strong> ${which}. Al volver la conexión la cuenta ya no estaba abierta: puede que se cobrara desde otro aparato. <button type="button" class="btn btn-small" data-action="caja-revisado">Ya lo he revisado</button>`, true);
  }
  function boxInner(compact) {
    const title = (name, small = '', actions = '') => `<div class="area-head"><div class="area-title">${name} <small>${small}</small></div>${actions}</div>`;
    const review = compact ? '' : refusedNote();
    if (!box) return title('Caja') + review + (boxError ? note(`<strong>No se puede leer la caja.</strong> ${esc(boxError)}`, true) : '<div class="empty-state">Leyendo la caja…</div>');
    const c = box.caja, copy = box.copia.tipo === 'copia';
    if (!c) return title('Caja') + review + (compact ? '' : syncNote(box.copia));
    const v = c.ventas, cash = c.efectivo, waiting = unpaid(), queued = ctx.queued();
    const notes = [
      review, copy && !compact && syncNote(box.copia),
      boxError && note(`<strong>${esc(boxError)}</strong> Lo que ves es de las ${hour(box.at)}.`, true),
      queued.n && note(`<strong>${plural(queued.n, 'cobro hecho', 'cobros hechos')} en este aparato sin conexión (${money(queued.total)}).</strong> Entrarán en la caja en cuanto vuelva la conexión.`, true),
      !copy && c.fondo === null && note('¿Con cuánto efectivo empieza el cajón? Escríbelo una vez y cada corte lo deja puesto para la caja siguiente. <button type="button" class="btn btn-small" data-action="caja-fondo">Poner el fondo</button>')
    ].filter(Boolean).join('');
    const actions = copy ? '<span class="mod-label">Se lleva en el ordenador del local</span>'
      : `<div class="head-actions"><button type="button" class="btn" data-action="caja-mov">Entrada o salida</button><button type="button" class="btn btn-primary" data-action="caja-corte">Hacer corte de caja</button></div>`;
    return `${title(`Caja n.º ${c.n}`, `abierta desde ${since(c.desde)}`, actions)}${notes}
      <div class="summary-strip">
        ${tile('Cobrado', money(v.total), plural(v.cobros, 'cobro', 'cobros'))}
        ${tile('Efectivo en el cajón', money(cash.esperado), c.fondo ? `con ${money(c.fondo)} de fondo` : 'sin fondo inicial')}
        ${tile('Tarjeta', money(c.tarjeta), c.otros ? `y ${money(c.otros)} con otros pagos` : '')}
        ${tile('Por cobrar', money(waiting.total), plural(waiting.mesas, 'cuenta abierta', 'cuentas abiertas'))}
      </div>
      ${compact ? '' : `<div class="management-grid"><section class="panel">${paidList(c)}</section><section class="panel">${cashPanel(c, copy)}</section></div>`}`;
  }
  function paidList(c) {
    const list = (ctx.getState().paid || []).filter(p => p.caja === c.n && !p.courtesy).sort((a, b) => b.paidAt - a.paidAt), limit = open.paid ? list.length : 10;
    const last = c.ultimo ? `<div class="caja-last"><span>Último corte: n.º ${c.ultimo.n}, ${since(c.ultimo.at)} · ${money(c.ultimo.total)} ${gapPill(c.ultimo.descuadre)}</span><button type="button" class="btn btn-small" data-action="caja-ver" data-clave="${esc(c.ultimo.clave)}">Ver</button></div>` : '';
    return `<h2>Cobros de esta caja</h2>
      ${list.length ? list.slice(0, limit).map(p => paidRow(p)).join('') : '<div class="empty-state">Todavía no hay cobros en esta caja.</div>'}
      ${list.length > 10 ? `<button type="button" class="btn btn-small caja-more" data-action="caja-todos">${open.paid ? 'Ver menos' : `Ver los ${list.length}`}</button>` : ''}
      ${last}`;
  }
  function paidRow(p, day = '') {
    const tags = [p.partial && `parte ${p.part}${p.parts ? ` de ${p.parts}` : ''}`, p.courtesy && 'invitación', !p.courtesy && Number(p.discountPercent) > 0 && `dto. ${p.discountPercent} %`, p.offline && 'sin conexión'].filter(Boolean);
    const dishes = day && (!p.partial || p.last) ? (p.items || []).map(i => `${i.qty}× ${i.name}`).join(', ') : '';
    return `<div class="detail-row"><span>${hour(p.paidAt)} · <b>${esc(p.tableId || 'Para recoger')}</b> · ${esc(p.method || 'Cobro')}${tags.length ? ` <small>${esc(tags.join(' · '))}</small>` : ''}${ctx.invoiceButton(p, day)}${dishes ? `<small class="ticket-mods">${esc(dishes)}</small>` : ''}</span><strong>${money(p.courtesy ? 0 : p.total)}</strong></div>`;
  }
  const cashRows = (c, change = false) => `
      ${row(`Fondo inicial${change ? ` <button type="button" class="btn btn-small" data-action="caja-fondo">${c.fondo === null ? 'Poner' : 'Cambiar'}</button>` : ''}`, c.fondo === null ? 'Sin poner' : money(c.efectivo.fondo))}
      ${row('Cobros en efectivo', money(c.efectivo.cobros))}
      ${c.efectivo.entradas ? row('Entradas', `+${money(c.efectivo.entradas)}`) : ''}${c.efectivo.salidas ? row('Salidas', `−${money(c.efectivo.salidas)}`) : ''}${c.efectivo.gastos ? row('Gastos pagados en efectivo', `−${money(c.efectivo.gastos)}`) : ''}
      ${row('Debe haber en el cajón', money(c.efectivo.esperado), true)}`;
  function cashPanel(c, copy) {
    const moves = [
      ...c.movs.filter(m => m.tipo === 'entrada' || m.tipo === 'salida').map(m => ({ at:m.at, text:m.concepto, por:m.por, value:`${m.tipo === 'entrada' ? '+' : '−'}${money(m.importe)}`, id:m.id, off:m.anulado })),
      ...c.gastos.map(g => ({ at:g.at, text:g.concepto, por:g.proveedor, value:`−${money(g.importe)}` }))
    ].sort((a, b) => b.at - a.at);
    return `<h2>Efectivo</h2>${cashRows(c, !copy)}
      ${moves.length ? `<h3 class="caja-sub">Entradas, salidas y gastos</h3>${moves.map(m => `<div class="detail-row ${m.off ? 'is-off' : ''}"><span>${hour(m.at)} · ${esc(m.text)}${m.por ? ` <small>${esc(m.por)}</small>` : ''}${m.off ? ' <small>anulado</small>' : m.id && !copy ? ` <button type="button" class="btn btn-small" data-action="caja-anular" data-id="${esc(m.id)}">Anular</button>` : ''}</span><strong>${m.value}</strong></div>`).join('')}` : ''}`;
  }

  // ── Fondo, entradas y salidas ──
  function openFloat() {
    const c = box?.caja; if (!c) return;
    ctx.showModal(`${modalHead('Fondo inicial', 'El efectivo que ya hay en el cajón antes de empezar a cobrar, para dar cambio.')}
      ${amount('cajaImporte', 'Efectivo (€)', c.fondo === null ? '' : plain(c.fondo))}${personField()}
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancelar</button><button type="button" class="btn btn-primary" data-action="caja-fondo-ok" data-id="${newId()}">Guardar</button></div>`);
    $('#cajaImporte').focus();
  }
  function openMove() {
    ctx.showModal(`${modalHead('Entrada o salida de efectivo', 'Dinero que entra o sale del cajón y no es un cobro.')}
      <div class="caja-choice">
        <label><input type="radio" name="cajaTipo" value="salida" checked><span>Salida<small>Retirada, propinas, un recado</small></span></label>
        <label><input type="radio" name="cajaTipo" value="entrada"><span>Entrada<small>Cambio del banco, dinero que añades</small></span></label>
      </div>
      <div class="form-row">${amount('cajaImporte', 'Importe (€)')}${field('cajaConcepto', 'Motivo', 'maxlength="80" placeholder="Ej. Cambio del banco"')}</div>${personField()}
      <p class="panel-intro">Si es una compra, apúntala mejor en Informes › Gastos y reposición con pago en efectivo: sale igual de esta caja y además queda en tus gastos.</p>
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancelar</button><button type="button" class="btn btn-primary" data-action="caja-mov-ok" data-id="${newId()}">Apuntar</button></div>`);
    $('#cajaImporte').focus();
  }
  // Envía una acción de la caja desde un botón, que queda bloqueado mientras tanto.
  async function submit(button, action, done) {
    if (busy) return;
    busy = true; button.disabled = true;
    try { const out = await send(action); await done(out); }
    catch (e) { button.disabled = false; ctx.toast(e.message, true); }
    busy = false;
  }
  async function saveAmount(button, action, message) {
    const importe = parseMoney($('#cajaImporte').value);
    if (importe === null || Number.isNaN(importe)) { ctx.toast('Escribe el importe, por ejemplo 152,30.', true); $('#cajaImporte').focus(); return; }
    await submit(button, { ...action, id:button.dataset.id, importe, por:readPerson() }, () => { ctx.closeModal(); ctx.toast(message); });
  }

  // ── Hacer el corte ──
  const COINS = [200, 100, 50, 20, 10, 5, 2, 1, .5, .2, .1, .05, .02, .01];
  const coinName = v => (v >= 5 ? `${v} €` : v >= 1 ? `${v} €` : `${Math.round(v * 100)} cts`);
  async function openClosing() {
    if (!box?.caja || boxError) { await load(true); if (!box?.caja || boxError) { ctx.toast(boxError || 'La caja no está disponible.', true); return; } }
    const c = box.caja;
    if (form?.n !== c.n) form = { n:c.n, contado:'', queda:null, datafono:'', nota:'', billetes:{}, visto:c.efectivo.esperado };
    const hw = ctx.hardware().find(i => i.id === 'cash');
    ctx.showModal(`<div data-caja-form>${modalHead(`Corte de caja n.º ${c.n}`, `<span id="cajaPeriodo"></span>`)}
      <div id="cajaAvisos"></div>
      <div class="caja-cols"><section>
        <h3>Efectivo</h3><div id="cajaEsperado"></div>
        ${hw?.enabled && hw.drawer ? '<button type="button" class="btn btn-small caja-more" data-action="caja-cajon">Abrir el cajón para contar</button>' : ''}
        ${amount('cajaContado', 'Efectivo contado (€)', form.contado)}
        <details class="caja-coins" ${Object.keys(form.billetes).length ? 'open' : ''}><summary>Contar por billetes y monedas</summary><div>${COINS.map(v => `<label>${coinName(v)}<input inputmode="numeric" autocomplete="off" data-moneda="${v}" value="${form.billetes[v] || ''}" placeholder="0" aria-label="Cuántos de ${coinName(v)}"></label>`).join('')}</div></details>
        <div id="cajaDescuadre" class="caja-result" role="status"></div>
        ${amount('cajaQueda', 'Se queda en el cajón para la caja siguiente (€)', form.queda ?? '')}
        <p id="cajaRetira" class="panel-intro"></p>
      </section><section>
        <h3>Tarjeta</h3><div class="detail-row"><span>Cobrado con tarjeta</span><strong id="cajaTarjeta"></strong></div>
        ${amount('cajaDatafono', 'Total del datáfono (€), si lo quieres comprobar', form.datafono)}
        <div id="cajaDifTarjeta" class="caja-result" role="status"></div>
        <h3>Cierre</h3>${field('cajaNota', 'Nota', `maxlength="300" placeholder="Algo que convenga recordar" value="${esc(form.nota)}"`)}${personField()}
      </section></div>
      <div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancelar</button><button type="button" class="btn btn-primary" id="cajaConfirmar" data-action="caja-corte-ok"></button></div></div>`, true);
    paintForm();
  }
  function readForm(input) {
    if (input.dataset.moneda) {
      const n = Math.max(0, Math.min(10000, Math.floor(Number(input.value.replace(/\D/g, '')) || 0)));
      if (n) form.billetes[input.dataset.moneda] = n; else delete form.billetes[input.dataset.moneda];
      const total = Object.entries(form.billetes).reduce((s, [v, k]) => s + Math.round(Number(v) * 100) * k, 0) / 100;
      form.contado = Object.keys(form.billetes).length ? plain(total) : '';
      $('#cajaContado').value = form.contado;
    } else if (input.id === 'cajaContado') { form.contado = input.value; form.billetes = {}; for (const el of $$('[data-moneda]')) el.value = ''; }
    else if (input.id === 'cajaQueda') form.queda = input.value;
    else if (input.id === 'cajaDatafono') form.datafono = input.value;
    else if (input.id === 'cajaNota') form.nota = input.value;
    else return;
    paintForm();
  }
  // Pone al día las cifras sin tocar lo que se está escribiendo.
  function paintForm() {
    if (!editing() || !box?.caja) return;
    const c = box.caja, v = c.ventas, waiting = unpaid(), queued = ctx.queued(), set = (id, html) => { const el = $(id); if (el && el.innerHTML !== html) el.innerHTML = html; };
    if (c.n !== form.n) { const last = c.ultimo; form = null; ctx.toast(`El corte n.º ${last.n} ya está hecho.`); openDetail(last.clave); return; }
    const due = c.efectivo.esperado, counted = parseMoney(form.contado), there = counted === null || Number.isNaN(counted) ? due : counted;
    if (counted === null) form.visto = due;
    if (form.queda === null) $('#cajaQueda').value = plain(Math.max(0, Math.min(c.fondo || 0, there)));
    const left = parseMoney($('#cajaQueda').value) ?? 0, card = parseMoney(form.datafono), diff = (a, b) => Math.round((a - b) * 100) / 100;
    set('#cajaPeriodo', `Desde ${since(c.desde)} hasta ahora · ${plural(v.cobros, 'cobro', 'cobros')} · ${money(v.total)}`);
    set('#cajaAvisos', [
      diff(due, form.visto) && note(`<strong>Ha cambiado el efectivo mientras contabas.</strong> Antes debía haber ${money(form.visto)} y ahora ${money(due)}.`, true),
      queued.n && note(`<strong>Este aparato tiene ${plural(queued.n, 'cobro', 'cobros')} sin enviar (${money(queued.total)}).</strong> Espera a que vuelva la conexión para que entren en este corte.`, true),
      waiting.mesas && note(`Quedan ${plural(waiting.mesas, 'cuenta abierta', 'cuentas abiertas')} (${money(waiting.total)}). Lo que se cobre después entrará en la caja siguiente.`),
      v.porDia.length > 1 && note(`Este corte junta las ventas de ${v.porDia.length} días: ${v.porDia.map(d => shortDay(d.dia)).join(', ')}.`),
      c.tardios.n && note(`Incluye ${plural(c.tardios.n, 'cobro', 'cobros')} (${money(c.tardios.total)}) de antes del corte anterior, que ${c.tardios.n === 1 ? 'llegó' : 'llegaron'} después por hacerse sin conexión.`)
    ].filter(Boolean).join(''));
    set('#cajaEsperado', cashRows(c));
    const gap = counted === null ? null : diff(counted, due), result = (id, n, text) => { const el = $(id); el.className = `caja-result ${gapClass(n)}`; el.textContent = text; };
    result('#cajaDescuadre', Number.isNaN(gap) ? null : gap, Number.isNaN(gap) ? 'Ese importe no se entiende. Escríbelo así: 152,30' : gap === null ? '' : gap === 0 ? 'El efectivo cuadra' : `${gapText(gap)} en el cajón`);
    set('#cajaRetira', Number.isNaN(left) ? 'Ese importe no se entiende. Escríbelo así: 100,00' : left > there ? `No pueden quedar ${money(left)}: solo hay ${money(there)}.` : `Se retiran del cajón <strong>${money(diff(there, left))}</strong>.`);
    set('#cajaTarjeta', money(c.tarjeta));
    const cardGap = card === null ? null : diff(card, c.tarjeta);
    result('#cajaDifTarjeta', Number.isNaN(cardGap) ? null : cardGap, card === null ? '' : Number.isNaN(cardGap) ? 'Ese importe no se entiende. Escríbelo así: 152,30' : cardGap === 0 ? 'La tarjeta cuadra' : `${gapText(cardGap)} en el datáfono`);
    set('#cajaConfirmar', counted === null ? 'Hacer el corte sin contar' : 'Hacer el corte');
  }
  async function confirmClosing(button) {
    const c = box.caja, contado = parseMoney(form.contado), datafono = parseMoney(form.datafono), queda = parseMoney($('#cajaQueda').value) ?? 0;
    if ([contado, datafono, queda].some(Number.isNaN)) { ctx.toast('Revisa los importes: escríbelos así, 152,30.', true); return; }
    const there = contado ?? c.efectivo.esperado;
    if (queda > Math.max(0, there)) { ctx.toast(`No pueden quedar ${money(queda)} en el cajón: solo hay ${money(there)}.`, true); $('#cajaQueda').focus(); return; }
    const action = { type:'cash.close', n:form.n, esperado:c.efectivo.esperado, contado, datafono, fondoSiguiente:queda, billetes:form.billetes, nota:form.nota, por:readPerson() };
    await submit(button, action, out => {
      form = null; open.paid = false;
      showDetail(out.corte, `Corte n.º ${out.corte.n} hecho`);
      printAfterClosing(out.corte);
    });
    if (form) refresh(true); // no se ha podido: puede que la caja haya cambiado
  }

  // ── Un corte ya hecho: lo mismo que sale en el papel, y los productos ──
  const ticketOf = corte => window.KouzinaEscpos.cashTicket(corte, { fiscal:ctx.getState().fiscal || {}, venue:ctx.venue() });
  // Con servidor del local lo imprime él, salvo que la Caja use el diálogo de imprimir de este aparato.
  function printAfterClosing(corte) {
    const hw = ctx.hardware(), cash = hw.find(i => i.id === 'cash');
    if (hw.some(i => i.enabled) && (!ctx.isHub() || cash?.connection === 'browser')) ctx.print(ticketOf(corte));
  }
  async function openDetail(key) {
    ctx.showModal(`${modalHead('Corte de caja', 'Leyendo…')}<div class="empty-state">Un momento…</div>`, true);
    try { showDetail((await call('caja/corte', { clave:key })).corte); }
    catch (e) { ctx.showModal(`${modalHead('Corte de caja', '')}${note(esc(e.message), true)}`); }
  }
  function showDetail(corte, title = `Corte de caja n.º ${corte.n}`) {
    shown = corte;
    const t = ticketOf(corte), withSign = v => (/^[+-]?[\d.]+,\d\d$/.test(v) ? `${v} €` : v), products = corte.ventas.productos;
    const lines = t.rows.map(r => (r === null ? '' : typeof r === 'string' ? `<h3 class="caja-sub">${esc(r.charAt(0) + r.slice(1).toLowerCase())}</h3>` : row(esc(r[0]), esc(withSign(r[1] ?? '')), r[2]))).join('');
    ctx.showModal(`${modalHead(title, t.preLines.map(esc).join(' · '))}
      <div class="cart-total caja-total"><span>Total cobrado</span><strong>${money(t.total)}</strong></div>
      ${lines}
      ${corte.ventas.iva.length ? `<h3 class="caja-sub">IVA incluido</h3>${corte.ventas.iva.map(i => row(`${i.tipo} % · base ${money(i.base)}`, money(i.cuota))).join('')}` : ''}
      ${products.length ? `<details class="caja-more"><summary>Productos vendidos (${products.length})</summary>${products.map(p => row(`${p.uds ? `${p.uds}× ` : ''}${esc(p.nombre)}`, money(p.total))).join('')}</details>` : ''}
      <div class="modal-actions"><button type="button" class="btn" data-action="caja-imprimir">🖶 Imprimir</button><button type="button" class="btn btn-primary" data-action="close-modal">Cerrar</button></div>`, true);
  }

  // ── Informes → Cortes de caja ──
  const closings = () => [...(box?.cortes || []), ...older];
  function renderClosings(main) {
    if (!$('#cajaCortes', main)) main.innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Edición Owner · Informes</div><h1 class="page-title">Cortes de caja</h1><p class="page-subtitle">Cada corte cierra las ventas y el efectivo desde el corte anterior, y ya no cambia.</p></div><div class="head-actions"><button type="button" class="btn" data-action="caja-csv-cortes">Descargar para Excel</button></div></div>
      <div id="cajaCopia"></div>${boxBlock(true)}<section class="panel" id="cajaCortes"></section>`;
    else paintBox();
    paintClosings();
  }
  function paintClosings() {
    const el = $('#cajaCortes'); if (!el) return;
    const rows = closings();
    paint($('#cajaCopia'), syncNote(box?.copia, true));
    paint(el, `<h2>Cortes hechos</h2>${!box ? '<div class="empty-state">Leyendo los cortes…</div>' : !rows.length ? '<div class="empty-state"><strong>Todavía no hay ningún corte</strong>Haz el primero al cerrar el día: cuenta el efectivo y Kouzina te dice si cuadra.</div>' : `
      <div class="management-table-wrap"><table class="management-table caja-table"><thead><tr><th>N.º</th><th>Hecho</th><th class="is-wide">Por</th><th class="is-wide is-num">Cobros</th><th class="is-num">Total</th><th class="is-wide is-num">Efectivo</th><th class="is-wide is-num">Tarjeta</th><th>Efectivo contado</th><th></th></tr></thead><tbody>${rows.map(c => `<tr><td>${c.n}</td><td class="is-date">${shortDay(madrid(c.hasta).day)}<small>${hour(c.hasta)}</small></td><td class="is-wide">${esc(c.por || '')}</td><td class="is-wide is-num">${c.cobros}</td><td class="is-num"><strong>${money(c.total)}</strong></td><td class="is-wide is-num">${money(c.efectivo)}</td><td class="is-wide is-num">${money(c.tarjeta)}</td><td>${gapPill(c.descuadre)}</td><td class="row-actions"><button type="button" class="btn btn-small" data-action="caja-ver" data-clave="${esc(c.clave)}" aria-label="Ver el corte n.º ${c.n}">Ver</button></td></tr>`).join('')}</tbody></table></div>
      ${more ? '<button type="button" class="btn btn-small caja-more" data-action="caja-anteriores">Ver cortes anteriores</button>' : ''}`}`);
  }

  // ── Informes → Ventas: periodo ──
  const PRESETS = [['hoy', 'Hoy'], ['ayer', 'Ayer'], ['semana', '7 días'], ['mes', 'Este mes'], ['mes-pasado', 'Mes pasado']];
  const monthStart = (day, back = 0) => { const d = new Date(`${day.slice(0, 7)}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - back); return d.toISOString().slice(0, 10); };
  // Cada periodo se compara con lo que se le parece: un viernes con el viernes anterior, y
  // lo que va de mes con los mismos días del mes pasado.
  function preset(id) {
    const today = workDay(), make = (desde, hasta, antes) => ({ preset:id, desde, hasta, antes });
    if (id === 'ayer') return make(addDays(today, -1), addDays(today, -1), [addDays(today, -8), addDays(today, -8)]);
    if (id === 'semana') return make(addDays(today, -6), today, [addDays(today, -13), addDays(today, -7)]);
    if (id === 'mes') { const first = monthStart(today, 1), end = addDays(first, Number(today.slice(8)) - 1), last = addDays(monthStart(today), -1); return make(monthStart(today), today, [first, end < last ? end : last]); }
    if (id === 'mes-pasado') return make(monthStart(today, 1), addDays(monthStart(today), -1), [monthStart(today, 2), addDays(monthStart(today, 1), -1)]);
    return make(today, today, [addDays(today, -7), addDays(today, -7)]);
  }
  const custom = (desde, hasta) => ({ preset:'', desde, hasta, antes:desde === hasta ? [addDays(desde, -7), addDays(desde, -7)] : null });
  function setRange(next, from = null) { range = next; back = from; open.day = open.products = open.cuts = false; paintFilters(); refresh(true); }

  // ── Informes → Ventas: gráficas. Una sola serie: un color, y la cifra al pasar o enfocar ──
  function niceTop(max) { if (max <= 0) return 1; const k = 10 ** Math.floor(Math.log10(max)); return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].find(m => m * k >= max) * k; }
  const axis = n => `${n.toLocaleString('es-ES', { maximumFractionDigits:n < 10 ? 1 : 0 })} €`;
  function columns(items, label) {
    const max = Math.max(...items.map(i => i.total)), top = niceTop(max), peak = max > 0 ? items.findIndex(i => i.total === max) : -1, n = items.length;
    const wide = Math.ceil(n / 31), narrow = wide * Math.ceil(n / wide / 7), tick = i => (i % narrow === 0 ? '' : i % wide === 0 ? 'is-wide' : 'is-hidden');
    return `<div class="viz" role="group" aria-label="${esc(label)}"><div class="viz-y" aria-hidden="true"><span>${axis(top)}</span><span>${axis(top / 2)}</span><span>0</span></div>
      <div class="viz-plot"><div class="viz-cols">${items.map((i, k) => { const tag = i.day ? 'button' : 'div', height = i.total > 0 ? Math.max(1, i.total / top * 100) : 0;
        return `<${tag} class="viz-col" ${i.day ? `type="button" data-action="caja-dia" data-desde="${i.day}" data-hasta="${i.until || i.day}"` : 'tabindex="0" role="img"'} aria-label="${esc(`${i.title}: ${money(i.total)}, ${i.extra}`)}" data-valor="${esc(money(i.total))}" data-titulo="${esc(i.title)}" data-extra="${esc(i.extra)}"><i style="height:${height.toFixed(2)}%"></i>${k === peak ? `<b class="${k + .5 < n * .08 ? 'is-first' : k + .5 > n * .92 ? 'is-last' : ''}" style="bottom:${height.toFixed(2)}%">${money(i.total)}</b>` : ''}</${tag}>`; }).join('')}</div><div class="viz-tip" hidden></div></div>
      <div class="viz-x" aria-hidden="true">${items.map((i, k) => `<span class="${tick(k)}">${i.label}</span>`).join('')}</div></div>`;
  }
  function showTip(col) {
    const tip = col.closest('.viz-plot').querySelector('.viz-tip'), plot = tip.parentElement.getBoundingClientRect(), at = col.getBoundingClientRect();
    tip.replaceChildren(...[['strong', col.dataset.valor], ['span', col.dataset.titulo], ['small', col.dataset.extra]].map(([tag, text]) => { const el = document.createElement(tag); el.textContent = text; return el; }));
    tip.hidden = false;
    const left = at.left - plot.left + at.width / 2 - tip.offsetWidth / 2;
    tip.style.left = `${Math.max(0, Math.min(plot.width - tip.offsetWidth, left))}px`;
  }
  const hideTip = () => { for (const tip of $$('.viz-tip')) tip.hidden = true; };
  // Barras horizontales, con el nombre y la cifra escritos: no necesitan leyenda.
  function bars(rows, total, value = 'total') {
    const max = Math.max(...rows.map(r => r[value]), 0);
    return `<div class="hbars">${rows.map(r => `<div class="hbar"><span>${esc(r.name)}${r.hint ? `<small>${esc(r.hint)}</small>` : ''}</span><strong>${value === 'total' ? money(r.total) : `${r[value]} uds.`}</strong><i><b style="width:${max > 0 ? Math.max(0, r[value] / max * 100).toFixed(1) : 0}%"></b></i><small>${value === 'total' ? percent(r.total, total) : money(r.total)}</small></div>`).join('')}</div>`;
  }
  function hourItems(rows) {
    const place = h => (h + 24 - DAY_START) % 24, by = new Map(rows.map(r => [place(r.hora), r])), from = Math.min(...by.keys()), to = Math.max(...by.keys());
    return Array.from({ length:to - from + 1 }, (_, i) => { const r = by.get(from + i), h = (from + i + DAY_START) % 24; return { label:`${h} h`, title:`De ${h}:00 a ${(h + 1) % 24}:00`, total:r?.total || 0, extra:plural(r?.cobros || 0, 'cobro', 'cobros') }; });
  }
  // Días del periodo, también los que no se vendió nada. Más de dos meses: por meses.
  function dayRows(r) {
    const by = new Map(r.porDia.map(d => [d.dia, d])), days = [], end = r.hasta > r.hoy ? r.hoy : r.hasta;
    for (let d = r.desde; d <= end; d = addDays(d, 1)) days.push(by.get(d) || { dia:d, cobros:0, total:0, efectivo:0, tarjeta:0, otros:0 });
    if (days.length <= 62) return { by:'día', rows:days.map(d => ({ ...d, name:shortDay(d.dia), label:days.length <= 10 ? date(d.dia, { weekday:'short', day:'numeric' }).replace(',', '') : String(Number(d.dia.slice(8))), until:d.dia })) };
    const months = new Map();
    for (const d of days) { const m = d.dia.slice(0, 7); months.set(m, [...(months.get(m) || []), d]); }
    return { by:'mes', rows:[...months.values()].map(list => ({ dia:list[0].dia, until:list.at(-1).dia, name:date(list[0].dia, { month:'long', year:'numeric' }), label:date(list[0].dia, { month:'short' }), cobros:list.reduce((s, d) => s + d.cobros, 0), ...Object.fromEntries(['total', 'efectivo', 'tarjeta', 'otros'].map(k => [k, sum(list, k)])) })) };
  }

  // ── Informes → Ventas: página ──
  const ORIGIN = { sala:['Sala', 'lo apunta el equipo'], qr:['Carta QR', 'lo pide el cliente desde la mesa'], recogida:['Para recoger', 'pedidos para llevar'], 'sin-dato':['Sin dato', 'cobros de versiones anteriores'] };
  function renderSales(main) {
    range = range || preset('hoy');
    if ($('#ventasDatos', main)) return; // ya está: la pone al día refresh() cuando cambia algo
    main.innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Edición Owner · Informes</div><h1 class="page-title">Ventas</h1><p class="page-subtitle">Todo lo cobrado. Cada día va de 4:00 a 4:00, para que la noche cuente entera.</p></div><div class="head-actions"><button type="button" class="btn" data-action="caja-csv-ventas">Descargar para Excel</button></div></div>
      <div id="ventasFiltros" class="viz-filters"></div><div id="ventasCopia"></div><div id="ventasDatos"></div>`;
    paintFilters(); paintSales();
  }
  // Se pone al día sin rehacerlo: si no, se perdería la fecha que se está escribiendo.
  function paintFilters() {
    const el = $('#ventasFiltros'); if (!el) return;
    if (!el.firstChild) el.innerHTML = `<button type="button" class="btn btn-small" data-action="caja-volver"></button>
      <div class="subnav" role="group" aria-label="Periodo">${PRESETS.map(([id, label]) => `<button type="button" class="subnav-btn" data-action="caja-periodo" data-id="${id}">${label}</button>`).join('')}</div>
      <span class="viz-dates"><label>Del <input type="date" id="ventasDesde"></label><label>al <input type="date" id="ventasHasta"></label></span>`;
    const undo = $('[data-action="caja-volver"]', el);
    undo.hidden = !back; undo.textContent = back ? `← ${span(back.desde, back.hasta)}` : '';
    for (const b of $$('[data-action="caja-periodo"]', el)) { const on = b.dataset.id === range.preset; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on); }
    for (const [id, value] of [['ventasDesde', range.desde], ['ventasHasta', range.hasta]]) { const input = document.getElementById(id); input.max = workDay(); if (input !== document.activeElement) input.value = value; }
  }
  function paintSales() {
    const el = $('#ventasDatos'); if (!el) return;
    el.classList.remove('is-loading');
    paint($('#ventasCopia'), syncNote(report?.copia, true)); // aparte: cambia cada minuto y no debe repintar las gráficas
    paint(el, `${reportError ? note(`<strong>${esc(reportError)}</strong>${report ? ` Lo que ves es de las ${hour(report.at)}.` : ''}`, true) : ''}${report ? salesMarkup(report) : reportError ? '' : '<div class="empty-state">Sumando las ventas…</div>'}`);
  }
  function delta(r) {
    const { total, desde, hasta, aEstaHora, parcial } = r.anterior;
    if (!(total > 0) || parcial) return ''; // con Kouzina recién puesto, el periodo anterior no está entero
    const change = Math.round((r.total - total) / total * 100), when = `que ${desde === hasta ? 'el ' : 'del '}${span(desde, hasta).replace(/ ?– ?/, ' al ')}${aEstaHora ? ' a esta hora' : ''}`;
    return change === 0 ? `Igual ${when}` : `<b class="${change > 0 ? 'is-up' : 'is-down'}">${change > 0 ? '▲' : '▼'} ${Math.abs(change)} %</b> ${change > 0 ? 'más' : 'menos'} ${when}`;
  }
  function salesMarkup(r) {
    const one = r.desde === r.hasta, cash = sum(r.porMetodo.filter(m => m.clase === 'efectivo'), 'total');
    if (!r.cobros && !r.anulados.n && !r.invitaciones.n) return `<div class="empty-state"><strong>${range.preset === 'hoy' ? 'Hoy todavía no hay ventas' : 'No hay ventas en este periodo'}</strong>Elige otro día o periodo arriba.</div>${closingsPanel(r)}`;
    const days = dayRows(r), items = days.rows.map(d => ({ day:d.dia, until:d.until, label:d.label, title:d.name, total:d.total, extra:`${plural(d.cobros, 'cobro', 'cobros')} · efectivo ${money(d.efectivo)} · tarjeta ${money(d.tarjeta)}${d.otros ? ` · otros ${money(d.otros)}` : ''}` }));
    const products = [...r.productos].sort((a, b) => (open.units ? b.uds - a.uds : b.total - a.total)), limit = open.products ? products.length : 10;
    return `<div class="summary-strip">
        ${tile(one ? `Ventas · ${shortDay(r.desde)}` : 'Ventas', money(r.total), delta(r))}
        ${tile('Cuentas cobradas', String(r.tickets), r.cobros !== r.tickets ? `en ${plural(r.cobros, 'cobro', 'cobros')}` : '')}
        ${tile('Tique medio', money(r.ticketMedio))}
        ${tile('En efectivo', money(cash), r.total ? `${percent(cash, r.total)} de las ventas` : '')}
      </div>
      ${one ? '' : `<section class="panel management-section"><h2>Ventas por ${days.by}</h2><p class="panel-intro">Toca un ${days.by} para ver su detalle.</p>${columns(items, `Ventas por ${days.by}`)}
        <details class="caja-more"><summary>Ver en tabla</summary><div class="management-table-wrap"><table class="management-table caja-table"><thead><tr><th>${days.by === 'mes' ? 'Mes' : 'Día'}</th><th class="is-num">Cobros</th><th class="is-num">Efectivo</th><th class="is-num">Tarjeta</th><th class="is-num is-wide">Otros</th><th class="is-num">Total</th></tr></thead><tbody>${[...days.rows].reverse().map(d => `<tr><td>${esc(d.name)}</td><td class="is-num">${d.cobros}</td><td class="is-num">${money(d.efectivo)}</td><td class="is-num">${money(d.tarjeta)}</td><td class="is-num is-wide">${money(d.otros)}</td><td class="is-num"><strong>${money(d.total)}</strong></td></tr>`).join('')}</tbody></table></div></details></section>`}
      ${r.porHora.length ? `<section class="panel management-section"><h2>Ventas por hora</h2><p class="panel-intro">${one ? 'A qué hora se cobró.' : 'A qué horas se cobra, sumando todos los días del periodo.'}</p>${columns(hourItems(r.porHora), 'Ventas por hora')}</section>` : ''}
      <div class="management-grid management-section">
        <section class="panel"><h2>Cómo se paga</h2>${bars(r.porMetodo.map(m => ({ name:m.metodo, hint:plural(m.cobros, 'cobro', 'cobros'), total:m.total })), r.total)}</section>
        <section class="panel"><h2>Por dónde se pide</h2>${bars(r.porOrigen.map(o => ({ name:(ORIGIN[o.origen] || [o.origen])[0], hint:(ORIGIN[o.origen] || ['', ''])[1], total:o.total })), r.total)}</section>
      </div>
      <div class="management-grid management-section">
        <section class="panel"><div class="management-head"><h2>Productos</h2><div class="subnav" role="group" aria-label="Orden"><button type="button" class="subnav-btn ${open.units ? '' : 'is-active'}" aria-pressed="${!open.units}" data-action="caja-orden" data-id="total">Por importe</button><button type="button" class="subnav-btn ${open.units ? 'is-active' : ''}" aria-pressed="${open.units}" data-action="caja-orden" data-id="uds">Por unidades</button></div></div>
          ${bars(products.slice(0, limit).map(p => ({ name:p.nombre, hint:open.units ? '' : p.uds ? `${p.uds} uds.` : '', total:p.total, uds:p.uds })), r.total, open.units ? 'uds' : 'total')}
          ${products.length > 10 ? `<button type="button" class="btn btn-small caja-more" data-action="caja-productos">${open.products ? 'Ver menos' : `Ver los ${products.length} productos`}</button>` : ''}</section>
        <div class="caja-stack"><section class="panel"><h2>Categorías de la carta</h2>${bars(r.porFamilia.map(f => ({ name:f.familia, hint:f.uds ? `${f.uds} uds.` : '', total:f.total })), r.total)}</section>
        <section class="panel"><h2>IVA y otros datos</h2>
          ${r.iva.map(i => row(`IVA ${i.tipo} % · base ${money(i.base)}`, money(i.cuota))).join('')}
          ${r.facturas.n ? row(`Facturas emitidas <small>${r.facturas.series.map(s => esc(s.n > 1 ? `${s.primera} a ${s.ultima}` : s.primera)).join(' · ')}</small>`, String(r.facturas.n)) : ''}
          ${[['descuentos', 'Descuentos'], ['invitaciones', 'Invitaciones'], ['anulados', 'Pedidos cancelados sin cobrar'], ['sinConexion', 'Cobrado sin conexión y enviado después']].filter(([k]) => r[k].n).map(([k, label]) => row(`${label} (${r[k].n})`, money(r[k].total))).join('')}</section></div>
      </div>
      ${one ? dayPayments(r) : ''}${closingsPanel(r)}`;
  }
  function dayPayments(r) {
    if (payments?.dia !== r.desde) return '';
    const list = payments.cobros, voids = payments.anulados, limit = open.day ? list.length : 15;
    return `<section class="panel management-section"><h2>Cobros del día</h2>${list.slice(0, limit).map(p => paidRow(p, r.desde)).join('')}
      ${list.length > 15 ? `<button type="button" class="btn btn-small caja-more" data-action="caja-dia-todos">${open.day ? 'Ver menos' : `Ver los ${list.length}`}</button>` : ''}
      ${voids.length ? `<h3 class="caja-sub">Pedidos cancelados</h3>${voids.map(v => `<div class="detail-row is-off"><span>${hour(v.at)} · <b>${esc(v.tableId)}</b>${v.por === 'cliente' ? ' · por el cliente' : ''}<small class="ticket-mods">${esc((v.items || []).map(i => `${i.qty}× ${i.name}`).join(', '))}</small></span><strong>${money(v.total)}</strong></div>`).join('')}` : ''}</section>`;
  }
  const closingsPanel = r => (r.cortes.length ? `<section class="panel"><h2>Cortes de caja</h2>${r.cortes.slice(0, open.cuts ? undefined : 7).map(c => `<div class="detail-row"><span>N.º ${c.n} · ${stamp(c.hasta)}${c.por ? ` · ${esc(c.por)}` : ''} ${gapPill(c.descuadre)} <button type="button" class="btn btn-small" data-action="caja-ver" data-clave="${esc(c.clave)}">Ver</button></span><strong>${money(c.total)}</strong></div>`).join('')}
    ${r.cortes.length > 7 ? `<button type="button" class="btn btn-small caja-more" data-action="caja-cortes-todos">${open.cuts ? 'Ver menos' : `Ver los ${r.cortes.length}`}</button>` : ''}</section>` : '');

  // ── Descarga para Excel en español: punto y coma, coma decimal y marca de UTF-8 ──
  function csvCell(v) {
    if (typeof v === 'number') return plain(v);
    const t = String(v ?? '').replace(/^(?=[=+\-@\t])/, "'"); // un nombre que empieza por «=» no es una fórmula
    return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  }
  function download(name, rows) {
    const url = URL.createObjectURL(new Blob([`\ufeff${rows.map(r => r.map(csvCell).join(';')).join('\r\n')}\r\n`], { type:'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href:url, download:`${name}.csv` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function salesCsv(r) {
    const n = String;
    return [
      [`Ventas de ${ctx.venue()}`], ['Desde', r.desde], ['Hasta', r.hasta], [],
      ['Total', r.total], ['Cuentas cobradas', n(r.tickets)], ['Cobros', n(r.cobros)], ['Tique medio', r.ticketMedio], [],
      ['Día', 'Cobros', 'Efectivo', 'Tarjeta', 'Otros', 'Total'], ...r.porDia.map(d => [d.dia, n(d.cobros), d.efectivo, d.tarjeta, d.otros, d.total]), [],
      ['Forma de pago', 'Cobros', 'Total'], ...r.porMetodo.map(m => [m.metodo, n(m.cobros), m.total]), [],
      ['Por dónde se pide', 'Total'], ...r.porOrigen.map(o => [(ORIGIN[o.origen] || [o.origen])[0], o.total]), [],
      ['Producto', 'Categoría', 'Unidades', 'Total'], ...r.productos.map(p => [p.nombre, p.familia, n(p.uds), p.total]), [],
      ['Hora', 'Cobros', 'Total'], ...r.porHora.map(h => [`${h.hora}:00`, n(h.cobros), h.total]), [],
      ['IVA %', 'Base', 'Cuota', 'Total'], ...r.iva.map(i => [n(i.tipo), i.base, i.cuota, i.total]), [],
      ['Otros datos', 'Número', 'Total'], ['Descuentos', n(r.descuentos.n), r.descuentos.total], ['Invitaciones', n(r.invitaciones.n), r.invitaciones.total], ['Pedidos cancelados sin cobrar', n(r.anulados.n), r.anulados.total], ['Facturas emitidas', n(r.facturas.n), r.facturas.total]
    ];
  }
  const closingsCsv = rows => [['Corte', 'Desde', 'Hasta', 'Hecho por', 'Cobros', 'Total', 'Efectivo', 'Tarjeta', 'Contado', 'Descuadre', 'Retirado'],
    ...rows.map(c => [String(c.n), ...[c.desde, c.hasta].map(t => new Date(t).toLocaleString('es-ES', { timeZone:TZ }).replace(',', '')), c.por, String(c.cobros), c.total, c.efectivo, c.tarjeta, c.contado ?? '', c.descuadre ?? '', c.retirada ?? ''])];

  // ── Botones ──
  async function handle(button) {
    const a = button.dataset.action;
    if (a === 'caja-ir') $('#cajaBlock')?.scrollIntoView({ behavior:'smooth', block:'start' });
    else if (a === 'caja-todos') { open.paid = !open.paid; paintBox(); }
    else if (a === 'caja-revisado') { ctx.clearRefused(); paintBox(); }
    else if (a === 'caja-fondo') openFloat();
    else if (a === 'caja-fondo-ok') await saveAmount(button, { type:'cash.float' }, 'Fondo guardado');
    else if (a === 'caja-mov') openMove();
    else if (a === 'caja-mov-ok') {
      const tipo = $('input[name="cajaTipo"]:checked').value, concepto = $('#cajaConcepto').value.trim();
      await saveAmount(button, { type:'cash.move', tipo, concepto }, tipo === 'entrada' ? 'Entrada apuntada' : 'Salida apuntada');
      if (!$('#cajaImporte')) ctx.openDrawer({ reason:'movimiento de caja' });
    }
    else if (a === 'caja-anular') {
      if (!button.dataset.seguro) { button.dataset.seguro = '1'; button.textContent = '¿Anular?'; button.classList.add('btn-danger'); return true; }
      await submit(button, { type:'cash.move.void', id:button.dataset.id, por:person() }, () => ctx.toast('Movimiento anulado'));
    }
    else if (a === 'caja-corte') await openClosing();
    else if (a === 'caja-cajon') await submit(button, { type:'cash.drawer', id:newId(), por:readPerson() }, () => { button.disabled = false; ctx.openDrawer({ reason:'contar la caja' }); });
    else if (a === 'caja-corte-ok') await confirmClosing(button);
    else if (a === 'caja-ver') await openDetail(button.dataset.clave);
    else if (a === 'caja-imprimir') { if (shown) ctx.print(ticketOf(shown)); }
    else if (a === 'caja-anteriores') {
      button.disabled = true;
      try { const next = await call('caja/cortes', { antes:closings().at(-1).clave }); older = [...older, ...next.cortes]; more = next.mas; } catch (e) { button.disabled = false; ctx.toast(e.message, true); }
      paintClosings();
    }
    else if (a === 'caja-periodo') setRange(preset(button.dataset.id));
    else if (a === 'caja-dia') setRange(custom(button.dataset.desde, button.dataset.hasta), range);
    else if (a === 'caja-volver') setRange(back.preset ? preset(back.preset) : back);
    else if (a === 'caja-orden') { open.units = button.dataset.id === 'uds'; paintSales(); }
    else if (a === 'caja-productos') { open.products = !open.products; paintSales(); }
    else if (a === 'caja-dia-todos') { open.day = !open.day; paintSales(); }
    else if (a === 'caja-cortes-todos') { open.cuts = !open.cuts; paintSales(); }
    else if (a === 'caja-csv-ventas') { if (report) download(`ventas-${ctx.shop}-${report.desde}${report.hasta === report.desde ? '' : `-a-${report.hasta}`}`, salesCsv(report)); }
    else if (a === 'caja-csv-cortes') { if (closings().length) download(`cortes-${ctx.shop}`, closingsCsv(closings())); else ctx.toast('Todavía no hay ningún corte.', true); }
    else return false;
    return true;
  }

  function init(context) {
    ctx = context;
    document.addEventListener('input', e => { if (form && e.target.closest('[data-caja-form]')) readForm(e.target); });
    document.addEventListener('change', e => {
      if (!['ventasDesde', 'ventasHasta'].includes(e.target.id)) return;
      clearTimeout(typing);
      typing = setTimeout(() => {
        let from = $('#ventasDesde')?.value, to = $('#ventasHasta')?.value;
        if (!(from > '2020') || !(to > '2020')) return; // el año, a medio escribir
        if (from > to) { if (e.target.id === 'ventasDesde') to = from; else from = to; }
        setRange(custom(from, to));
      }, 600);
    });
    // La cifra de cada barra: al pasar el ratón, con el teclado o, en un móvil, al tocarla.
    const touch = matchMedia('(hover: none)').matches;
    document.addEventListener('click', e => { const col = e.target.closest?.('div.viz-col'); if (col) showTip(col); else hideTip(); });
    for (const [on, off] of [['pointerover', 'pointerout'], ['focusin', 'focusout']]) {
      document.addEventListener(on, e => { const col = e.target.closest?.('.viz-col'); if (col && !(touch && on === 'pointerover')) showTip(col); });
      document.addEventListener(off, e => { if (e.target.closest?.('.viz-col')) hideTip(); });
    }
    setInterval(() => { if (document.visibilityState === 'visible') refresh(true); }, 60000);
  }
  const findPaid = id => payments?.cobros.find(p => p.id === id) || null;
  window.KouzinaVentas = { init, handle, refresh, boxBlock, renderSales, renderClosings, findPaid, workDay, dayStart, parseNumber, parseMoney };
})();
