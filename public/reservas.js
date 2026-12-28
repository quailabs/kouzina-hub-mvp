// Kouzina Hub · Reservas e inventario enlazados con el proyecto de Lovable (ver docs/RESERVAS.md).
// - Equipo: pestaña Reservas (confirmar, sentar, asignar mesa, crear) y avisos en las mesas del Salón.
// - Owner: Configuración → Reservas e inventario (conectar, vincular carta y mesas, incidencias).
// Los datos de clientes solo están en memoria: nunca en this.state ni en localStorage.
(() => {
  'use strict';
  let ctx = null;          // { shop, getState, toast, showModal, closeModal, esc, repaint, currentView, setView }
  let data = null;         // GET /api/reservas
  let config = null;       // GET /api/reservas/config
  let error = '', needPin = false, loading = false, day = '', editing = null, busy = false, draft = null, showAllDishes = false;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = v => ctx.esc(v);
  const STATUS = { pending:'Pendiente', confirmed:'Confirmada', rejected:'Rechazada', cancelled:'Cancelada', completed:'Completada' };
  const CHANNEL = { whatsapp:'WhatsApp', message:'Mensaje', phone:'Teléfono', manual:'En persona', api:'Web' };
  const pinKey = () => `kouzina:${ctx.shop}:reservas-pin`;
  const moduleOn = () => window.KOUZINA_PERFIL?.modulos?.reservas?.activo !== false;
  const enabled = () => moduleOn() && (Boolean(data?.linked) || needPin);

  async function call(path = '', body) {
    let res;
    try {
      res = await fetch(`/api/reservas${path}?shop=${encodeURIComponent(ctx.shop)}`, { method:body ? 'POST' : 'GET', headers:{ 'x-reservas-pin':localStorage.getItem(pinKey()) || '', ...(body ? { 'content-type':'application/json' } : {}) }, body:body ? JSON.stringify(body) : undefined, cache:'no-store' });
    } catch (_) { throw new Error('Sin conexión con el servidor de Kouzina.'); }
    const out = await res.json().catch(() => ({}));
    if (res.ok) needPin = false;
    if (!res.ok) { if (out.pin) needPin = true; throw Object.assign(new Error(out.error || `Error ${res.status}`), { confirm:out.confirm === true, pin:out.pin === true }); }
    return out;
  }
  async function load() {
    if (loading || !moduleOn()) return;
    loading = true;
    const was = enabled(), before = JSON.stringify(data);
    try { data = await call(); error = ''; } catch (e) { error = e.pin ? '' : e.message; if (e.pin) data = null; }
    loading = false;
    if (was !== enabled() || before !== JSON.stringify(data) || (error && ctx.currentView() === 'reservas')) ctx.repaint(was !== enabled());
  }
  async function loadConfig() { try { config = await call('/config'); } catch (e) { config = { error:e.message }; } renderConfig($('#main')); }

  // ── Fechas ──
  const today = () => data?.today || new Intl.DateTimeFormat('en-CA', { timeZone:'Europe/Madrid' }).format(new Date());
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const fmtDay = iso => iso === today() ? 'Hoy' : iso === addDays(today(), 1) ? 'Mañana' : new Date(`${iso}T12:00:00Z`).toLocaleDateString('es-ES', { weekday:'long', day:'numeric', month:'long', timeZone:'UTC' });
  const mins = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const nowMins = () => mins(new Intl.DateTimeFormat('es-ES', { timeZone:'Europe/Madrid', hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).format(new Date()));
  const people = n => `${n} ${n === 1 ? 'persona' : 'personas'}`;
  const open = r => ['pending', 'confirmed'].includes(r.status);
  const ago = at => { if (!at) return 'todavía no'; const m = Math.floor((Date.now() - at) / 60000); return m < 1 ? 'ahora mismo' : m < 60 ? `hace ${m} min` : `el ${new Date(at).toLocaleString('es-ES', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' })}`; };

  // ── Salón ──
  function forTable(tableId) {
    if (!enabled() || !data?.linked) return null;
    const list = data.reservations.filter(r => r.reservation_date === today());
    const seated = list.find(r => r.seated?.tableId === tableId);
    if (seated) return seated;
    const now = nowMins();
    return list.filter(r => r.table === tableId && open(r) && !r.seated && mins(r.reservation_time) > now - 60).sort((a, b) => mins(a.reservation_time) - mins(b.reservation_time))[0] || null;
  }
  function tableBadge(tableId) {
    const r = forTable(tableId); if (!r) return '';
    return `<div class="res-badge ${r.seated ? 'is-seated' : ''}">${r.seated ? '●' : '🔖'} ${esc(r.reservation_time)} · ${esc(r.customer_name)} · ${esc(r.party_size)}</div>`;
  }
  function tableNote(tableId) {
    const r = forTable(tableId); if (!r) return '';
    return `<div class="inline-note"><span>${r.seated ? 'Sentados con reserva' : 'Reservada'}: <strong>${esc(r.reservation_time)} · ${esc(r.customer_name)}</strong> · ${people(r.party_size)}${r.allergies ? ` · <strong class="res-allergy">Alergias: ${esc(r.allergies)}</strong>` : ''}${r.notes ? ` · ${esc(r.notes)}` : ''}</span>${r.seated ? '' : `<button class="btn btn-small btn-primary" data-action="res-seat-now" data-id="${esc(r.id)}" data-table-id="${esc(tableId)}">Sentar</button>`}</div>`;
  }
  function salonNote() {
    if (!data?.linked || !enabled()) return '';
    const list = data.reservations.filter(r => r.reservation_date === today() && open(r)), pending = data.reservations.filter(r => r.status === 'pending' && r.reservation_date >= today()).length;
    if (!list.length && !pending) return '';
    return `<button type="button" class="res-strip" data-action="res-open">🔖 <span><strong>${list.length ? `${list.length} ${list.length === 1 ? 'reserva' : 'reservas'} hoy · ${people(list.reduce((s, r) => s + r.party_size, 0))}` : 'Hoy no hay reservas'}</strong>${pending ? ` · <strong class="res-allergy">${pending} sin confirmar</strong>` : ''}</span><span>Ver reservas</span></button>`;
  }

  // ── Pestaña Reservas ──
  function syncNote() {
    const s = data.sync;
    if (error) return `<div class="inline-note is-warn"><span>${esc(error)} Lo que ves puede estar atrasado.</span></div>`;
    const fails = s.failures.length ? `<div class="inline-note is-warn"><span>${s.failures.map(f => `<strong>${esc(f.what)}</strong>: Lovable no aceptó el cambio. ${esc(f.error)}.`).join('<br>')}</span><button class="btn btn-small" data-action="res-dismiss">Entendido</button></div>` : '';
    if (s.error) return `${fails}<div class="inline-note is-warn"><span><strong>Sin sincronizar.</strong> ${esc(s.error)}. Últimos datos: ${ago(s.pulledAt)}.${s.pending ? ` ${s.pending} cambios guardados aquí se enviarán solos.` : ''}</span></div>`;
    return fails;
  }
  const byLocal = (a, b) => a.name.localeCompare(b.name, 'es', { numeric:true });
  function tableSelect(r) {
    return `<select data-res-table="${esc(r.id)}" aria-label="Mesa de ${esc(r.customer_name)}"><option value="">Sin mesa</option>${[...data.tables].sort(byLocal).map(t => {
      const clash = data.reservations.find(x => x.id !== r.id && x.table_id === t.id && x.reservation_date === r.reservation_date && open(x) && Math.abs(mins(x.reservation_time) - mins(r.reservation_time)) < data.turn);
      return `<option value="${esc(t.id)}" ${t.id === r.table_id ? 'selected' : ''} ${clash ? 'disabled' : ''}>${esc(t.local || t.name)} · ${esc(t.seats)} plazas${clash ? ` · ocupada ${esc(clash.reservation_time)}` : ''}</option>`;
    }).join('')}</select>`;
  }
  function card(r) {
    const b = (label, attrs, cls = '') => `<button class="btn btn-small ${cls}" data-id="${esc(r.id)}" ${attrs}>${label}</button>`;
    const actions = [];
    if (r.status === 'pending') actions.push(b('Confirmar', 'data-action="res-status" data-status="confirmed"', 'btn-primary'), b('Rechazar', 'data-action="res-status" data-status="rejected"'));
    if (r.status === 'confirmed' && !r.seated && r.reservation_date === today()) actions.push(b('Sentar', 'data-action="res-seat"', 'btn-primary'), b('No ha venido', 'data-action="res-status" data-status="cancelled" data-noshow="1"'));
    if (r.seated) actions.push(b(`Abrir mesa ${esc(r.seated.tableId)}`, `data-action="res-table" data-table-id="${esc(r.seated.tableId)}"`, 'btn-primary'), b('Completar', 'data-action="res-status" data-status="completed"'));
    if (r.status === 'confirmed' && !r.seated) actions.push(b('Cancelar', 'data-action="res-status" data-status="cancelled"'));
    if (['rejected', 'cancelled'].includes(r.status) && r.reservation_date >= today()) actions.push(b('Recuperar', 'data-action="res-status" data-status="confirmed"'));
    if (open(r)) actions.push(b('Editar', 'data-action="res-edit"'));
    const flags = (r.ai_flags || []).length ? `<p class="res-flag">Revisar: ${esc(r.ai_flags.join('. '))}</p>` : '';
    return `<article class="res-card is-${esc(r.status)}">
      <div class="res-time"><strong>${esc(r.reservation_time)}</strong><small>${people(r.party_size)}</small></div>
      <div class="res-body"><div class="res-name"><strong>${esc(r.customer_name)}</strong><span class="res-state">${r.seated ? 'En la mesa' : STATUS[r.status] || esc(r.status)}</span></div>
        <p>${[CHANNEL[r.channel] || r.channel, r.zone, r.occasion].filter(Boolean).map(esc).join(' · ')}${r.customer_phone ? ` · <a href="tel:${esc(String(r.customer_phone).replace(/[^\d+]/g, ''))}">${esc(r.customer_phone)}</a>` : ''}</p>
        ${r.allergies ? `<p class="res-allergy">Alergias: ${esc(r.allergies)}</p>` : ''}${r.notes ? `<p>${esc(r.notes)}</p>` : ''}${flags}
        <div class="res-actions">${open(r) && !r.seated ? tableSelect(r) : r.table ? `<span class="mod-label">Mesa ${esc(r.table)}</span>` : ''}${actions.join('')}</div></div></article>`;
  }
  function render(main) {
    if (needPin) {
      main.innerHTML = `<div class="page-head"><div><div class="page-kicker">Panel del equipo</div><h1 class="page-title">Reservas</h1></div></div><section class="panel" style="max-width:420px"><h2>PIN de reservas</h2><p class="panel-intro">Protege los datos de los clientes. Se pide una vez en cada dispositivo.</p><div class="form-field"><label for="resPin">PIN</label><input id="resPin" type="password" inputmode="numeric" autocomplete="off"></div><button class="btn btn-primary" data-action="res-pin">Entrar</button></section>`;
      return;
    }
    if (!data?.linked) { main.innerHTML = `<div class="empty-state">${esc(error || 'Las reservas todavía no están conectadas. Hazlo en Owner, Configuración, Reservas e inventario.')}</div>`; return; }
    if (main.contains(document.activeElement) && document.activeElement.matches('[data-res-table]')) return; // no cerrar el desplegable abierto
    day = day || today();
    const list = data.reservations.filter(r => r.reservation_date === day), active = list.filter(open), closed = list.filter(r => !open(r));
    const elsewhere = data.reservations.filter(r => r.status === 'pending' && r.reservation_date !== day && r.reservation_date >= today());
    const waiting = data.waitlist.filter(w => w.desired_date === day);
    main.innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Panel del equipo</div><h1 class="page-title">Reservas</h1><p class="page-subtitle">${data.restaurant ? `${esc(data.restaurant)} · ` : ''}WhatsApp, llamadas, web y las que apuntes aquí. Actualizado ${ago(data.sync.pulledAt)}.</p></div>
        <div class="head-actions"><button class="btn btn-primary" data-action="res-new">＋ Nueva reserva</button></div></div>
      ${syncNote()}
      <div class="res-days"><button class="btn" data-action="res-day" data-day="${addDays(day, -1)}" ${day <= addDays(today(), -1) ? 'disabled' : ''} aria-label="Día anterior">‹</button><strong>${esc(fmtDay(day))}</strong><button class="btn" data-action="res-day" data-day="${addDays(day, 1)}" aria-label="Día siguiente">›</button><input type="date" id="resDay" value="${esc(day)}" min="${addDays(today(), -1)}" max="${addDays(today(), 90)}" aria-label="Ir a una fecha">${day !== today() ? `<button class="btn" data-action="res-day" data-day="${today()}">Hoy</button>` : ''}<span class="mod-label">${active.length} ${active.length === 1 ? 'reserva' : 'reservas'} · ${people(active.reduce((s, r) => s + r.party_size, 0))}</span></div>
      ${elsewhere.length ? `<div class="inline-note"><span>Sin confirmar otros días: ${[...new Set(elsewhere.map(r => r.reservation_date))].slice(0, 6).map(d => `<button class="btn btn-small" data-action="res-day" data-day="${esc(d)}">${esc(fmtDay(d))} (${elsewhere.filter(r => r.reservation_date === d).length})</button>`).join(' ')}</span></div>` : ''}
      <div class="res-list">${active.map(card).join('') || '<div class="empty-state">No hay reservas para este día.</div>'}</div>
      ${waiting.length ? `<div class="menu-section-head"><h3>Lista de espera</h3></div><div class="res-list">${waiting.map(w => `<article class="res-card"><div class="res-time"><strong>${esc(String(w.desired_time).slice(0, 5))}</strong><small>${people(w.party_size)}</small></div><div class="res-body"><div class="res-name"><strong>${esc(w.customer_name)}</strong><span class="res-state">${w.status === 'notified' ? 'Avisado' : 'Esperando'}</span></div><p>${[w.zone, w.customer_phone, w.notes].filter(Boolean).map(esc).join(' · ')}</p></div></article>`).join('')}</div>` : ''}
      ${closed.length ? `<details class="res-closed"><summary>Completadas, canceladas y rechazadas (${closed.length})</summary><div class="res-list">${closed.map(card).join('')}</div></details>` : ''}`;
  }

  function openForm(r = null) {
    editing = r;
    const v = r || { customer_name:'', reservation_date:day && day >= today() ? day : today(), reservation_time:'21:00', party_size:2 };
    const field = (id, label, input) => `<div class="form-field"><label for="${id}">${label}</label>${input}</div>`;
    ctx.showModal(`<div class="modal-head"><div><h2>${r ? 'Editar reserva' : 'Nueva reserva'}</h2><p>${r ? esc(r.customer_name) : 'Queda confirmada y aparece también en Lovable.'}</p></div><button class="icon-close" data-action="close-modal" aria-label="Cerrar">×</button></div>
      ${field('resName', 'Nombre', `<input id="resName" value="${esc(v.customer_name)}" autocomplete="off">`)}
      <div class="form-row">${field('resDate', 'Fecha', `<input id="resDate" type="date" value="${esc(v.reservation_date)}" min="${today()}" max="${addDays(today(), 90)}">`)}${field('resTime', 'Hora', `<input id="resTime" type="time" step="300" value="${esc(v.reservation_time)}">`)}</div>
      <div class="form-row">${field('resPeople', 'Personas', `<input id="resPeople" type="number" min="1" max="200" value="${esc(v.party_size)}">`)}${field('resZone', 'Zona', `<select id="resZone"><option value="">Sin preferencia</option>${data.zones.map(z => `<option ${z === v.zone ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>`)}</div>
      <div class="form-row">${field('resPhone', 'Teléfono', `<input id="resPhone" type="tel" value="${esc(v.customer_phone || '')}">`)}${field('resEmail', 'Correo', `<input id="resEmail" type="email" value="${esc(v.customer_email || '')}">`)}</div>
      ${field('resAllergies', 'Alergias', `<input id="resAllergies" value="${esc(v.allergies || '')}">`)}${field('resNotes', 'Notas', `<input id="resNotes" value="${esc(v.notes || '')}">`)}
      ${r ? '' : field('resChannel', 'Cómo ha reservado', '<select id="resChannel"><option value="phone">Teléfono</option><option value="manual">En persona</option><option value="whatsapp">WhatsApp</option></select>')}
      <div id="resFormError"></div>
      <div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="res-save">Guardar</button></div>`);
    if (!r) $('#resName')?.focus();
  }
  async function saveForm(force) {
    const val = id => $(id)?.value ?? '';
    const body = { op:editing ? 'edit' : 'create', id:editing?.id, force, customer_name:val('#resName'), reservation_date:val('#resDate'), reservation_time:val('#resTime'), party_size:Number(val('#resPeople')), zone:val('#resZone'), customer_phone:val('#resPhone'), customer_email:val('#resEmail'), allergies:val('#resAllergies'), notes:val('#resNotes'), channel:val('#resChannel') || undefined };
    try { data = await call('', body); day = body.reservation_date; ctx.closeModal(); ctx.toast(editing ? 'Reserva actualizada' : 'Reserva guardada'); ctx.repaint(); }
    catch (e) { const box = $('#resFormError'); if (box) box.innerHTML = `<div class="inline-note is-warn"><span>${esc(e.message)}</span>${e.confirm ? '<button class="btn btn-small" data-action="res-save" data-force="1">Guardar de todos modos</button>' : ''}</div>`; }
  }
  function openSeat(r) {
    const state = ctx.getState(), busyTables = new Set(state.orders.map(o => o.tableId));
    ctx.showModal(`<div class="modal-head"><div><h2>Sentar a ${esc(r.customer_name)}</h2><p>${people(r.party_size)}${r.table ? ` · mesa asignada: ${esc(r.table)}` : ''}</p></div><button class="icon-close" data-action="close-modal" aria-label="Cerrar">×</button></div>
      ${r.allergies ? `<div class="inline-note is-warn"><span><strong>Alergias: ${esc(r.allergies)}</strong></span></div>` : ''}
      <div class="res-tables">${state.tables.map(t => `<button class="btn ${t.id === r.table ? 'btn-primary' : ''}" data-action="res-seat-now" data-id="${esc(r.id)}" data-table-id="${esc(t.id)}">${esc(t.id)}<small>${busyTables.has(t.id) ? 'con pedido' : esc(t.area || 'Sala')}</small></button>`).join('')}</div>`);
  }
  async function act(body, message) {
    if (busy) return false; busy = true;
    try { data = await call('', body); if (message) ctx.toast(message); ctx.repaint(); return true; }
    catch (e) { ctx.toast(e.message, true); ctx.repaint(); return false; }
    finally { busy = false; }
  }

  // ── Configuración ──
  function keepDraft() { if ($('#lkUrl')) draft = Object.fromEntries(['lkUrl', 'lkKey', 'lkEmail', 'lkPass', 'lkApp', 'lkPin'].map(id => [id, $(`#${id}`)?.value ?? ''])); }
  // Se llama también cuando llega una respuesta del servidor: para entonces la persona puede estar en
  // otra pantalla, y al pintar se borran las pestañas de Configuración.
  function renderConfig(main) {
    if (ctx.currentView() !== 'reservas-config') return;
    paintConfig(main);
    ctx.subnav();
  }
  function paintConfig(main) {
    if (!config) { config = { loading:true }; loadConfig(); }
    const c = config, d = draft || {};
    const head = '<div class="page-head"><div><div class="page-kicker">Configuración</div><h1 class="page-title">Reservas e inventario</h1><p class="page-subtitle">Conecta Kouzina con tu proyecto de Lovable: las reservas aparecen en el Salón y cada venta descuenta el stock de allí.</p></div></div>';
    if (c.loading) { main.innerHTML = `${head}<div class="empty-state">Cargando…</div>`; return; }
    if (c.error) { main.innerHTML = `${head}<div class="inline-note is-warn"><span>${esc(c.error)}</span><button class="btn btn-small" data-action="res-config-reload">Reintentar</button></div>${needPin ? '<section class="panel" style="max-width:420px"><div class="form-field"><label for="resPin">PIN de reservas</label><input id="resPin" type="password" inputmode="numeric"></div><button class="btn btn-primary" data-action="res-pin">Entrar</button></section>' : ''}`; return; }
    if (c.mirrored) { main.innerHTML = `${head}<div class="inline-note"><span>Este local tiene su propio servidor. Conéctalo desde el TPV del local, en esta misma pantalla.</span></div>`; return; }
    const val = (id, saved) => esc(d[id] ?? saved ?? '');
    const form = `<section class="panel management-section"><div class="management-head"><div><h2>${c.linked ? 'Cuenta conectada' : 'Conectar'}</h2><p class="panel-intro">En Lovable, crea una cuenta para Kouzina desde la pantalla de acceso y dale el rol Administrador en Equipo. La dirección y la clave están en el archivo .env del proyecto: puedes pegarlo entero en el primer campo.</p></div></div>
      <div class="form-field"><label for="lkUrl">Dirección (VITE_SUPABASE_URL)</label><input id="lkUrl" value="${val('lkUrl', c.url || c.preset?.url)}" placeholder="https://xxxxxxxx.supabase.co" autocomplete="off"></div>
      <div class="form-field"><label for="lkKey">Clave pública (VITE_SUPABASE_PUBLISHABLE_KEY)</label><input id="lkKey" value="${val('lkKey', c.key || c.preset?.key)}" autocomplete="off"></div>
      <div class="form-row"><div class="form-field"><label for="lkEmail">Correo de la cuenta</label><input id="lkEmail" type="email" value="${val('lkEmail', c.email)}" autocomplete="off"></div><div class="form-field"><label for="lkPass">Contraseña</label><input id="lkPass" type="password" value="${val('lkPass')}" autocomplete="new-password" placeholder="${c.linked ? 'En blanco para mantener la actual' : ''}"></div></div>
      <div class="form-row"><div class="form-field"><label for="lkApp">Dirección de la app de Lovable (opcional, para los correos al cliente)</label><input id="lkApp" value="${val('lkApp', c.appUrl)}" placeholder="https://tu-app.lovable.app" autocomplete="off"></div><div class="form-field"><label for="lkPin">PIN de reservas ${c.needsPin ? '(obligatorio)' : '(opcional)'}</label><input id="lkPin" type="password" inputmode="numeric" value="${val('lkPin')}" autocomplete="new-password" placeholder="${c.pinSet ? 'En blanco para mantener el actual' : 'Mínimo 6 cifras'}"></div></div>
      <div id="lkError"></div>
      <div class="modal-actions" style="justify-content:flex-start"><button class="btn btn-primary" data-action="res-connect">${c.linked ? 'Guardar y probar' : 'Conectar'}</button>${c.linked ? '<button class="btn" data-action="res-disconnect">Desconectar</button>' : ''}</div></section>`;
    if (!c.linked) { main.innerHTML = head + form; return; }
    const s = c.sync, m = c.missing, admin = c.role === 'admin', creatable = m.items.filter(i => i.ok).length;
    const row = (label, linked, total, kind, n) => `<div class="ticket-line res-link-row"><span><strong>${label}</strong><small class="ticket-mods">${linked} de ${total} vinculados</small></span>${n && admin ? `<button class="btn btn-small" data-action="res-create" data-kind="${kind}">Crear en Lovable los ${n} que faltan</button>` : ''}</div>`;
    const select = (kind, item, remotes) => `<select data-res-map="${kind}" data-id="${esc(item.id)}" aria-label="${esc(item.name)} en Lovable"><option value="">No vinculado</option>${remotes.map(r => `<option value="${esc(r.id)}" ${r.id === item.remote ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>`;
    const dishes = showAllDishes ? c.dishes : c.dishes.filter(x => !x.remote);
    const inventoryCount = ctx.getState().inventory.length;
    main.innerHTML = `${head}
      <section class="panel management-section"><div class="management-head"><div><h2>${esc(c.restaurant || 'Conectado')}</h2><p class="panel-intro">Datos de ${ago(s.pulledAt)}${s.pending ? ` · ${s.pending} cambios por enviar` : ' · todo enviado'}</p></div><button class="btn" data-action="res-sync">Sincronizar ahora</button></div>
        ${s.error ? `<div class="inline-note is-warn"><span>${esc(s.error)}. Se vuelve a intentar solo.</span></div>` : ''}
        ${admin ? '' : '<div class="inline-note is-warn"><span>La cuenta tiene rol Personal: las ventas y las reservas funcionan, pero las mermas, compras y recuentos hechos en Kouzina no se envían y se perderán al sincronizar. Dale el rol Administrador en Lovable y pulsa Guardar y probar.</span></div>'}
        ${s.mail ? `<div class="inline-note is-warn"><span>${esc(s.mail)}</span></div>` : ''}${s.skipped ? `<div class="inline-note is-warn"><span>${s.skipped} ingredientes no caben: Kouzina admite 300 referencias.</span></div>` : ''}
        ${c.failures.length ? `<div class="inline-note is-warn"><span>${c.failures.slice(0, 8).map(f => `<strong>${esc(f.what)}</strong>: ${esc(f.error)}`).join('<br>')}${c.failures.length > 8 ? `<br>y ${c.failures.length - 8} más` : ''}</span><button class="btn btn-small" data-action="res-retry">Reintentar</button><button class="btn btn-small" data-action="res-dismiss">Descartar</button></div>` : ''}
        ${row('Platos de la carta', c.dishes.length - m.dishes.length, c.dishes.length, 'dishes', m.dishes.length)}
        ${row('Ingredientes', c.linkedItems, inventoryCount, 'items', creatable)}
        ${row('Mesas', c.tables.length - m.tables.length, c.tables.length, 'tables', m.tables.length)}
      </section>
      <section class="panel management-section"><div class="management-head"><div><h2>Qué es cada plato en Lovable</h2><p class="panel-intro">Los que se llaman igual se vinculan solos. Un plato sin vincular se cobra igual, pero no descuenta el stock de Lovable.</p></div><button class="btn btn-small" data-action="res-toggle-all">${showAllDishes ? 'Ver solo los que faltan' : 'Ver todos'}</button></div>
        <div class="res-map">${dishes.slice(0, 300).map(x => `<label><span>${esc(x.name)}${x.remote && !x.recipe ? '<small>sin receta</small>' : ''}</span>${select('dishes', x, c.remoteDishes)}</label>`).join('') || '<p class="panel-intro">Todos los platos están vinculados.</p>'}</div></section>
      <section class="panel management-section"><div class="management-head"><div><h2>Mesas</h2><p class="panel-intro">Para ver cada reserva en su mesa del Salón.</p></div></div><div class="res-map">${c.tables.map(x => `<label><span>${esc(x.name)}</span>${select('tables', x, c.remoteTables)}</label>`).join('')}</div></section>
      ${form}`;
  }
  async function configCall(path, body, message) {
    if (busy) return; busy = true; keepDraft();
    const buttons = document.querySelectorAll('#main button'); buttons.forEach(b => { b.disabled = true; });
    try { config = await call(path, body); if (path === '/config') draft = null; if (message) ctx.toast(typeof message === 'function' ? message(config) : message); await load(); renderConfig($('#main')); }
    catch (e) { const box = $('#lkError'); if (path === '/config' && box) box.innerHTML = `<div class="inline-note is-warn"><span>${esc(e.message)}</span></div>`; else ctx.toast(e.message, true); }
    finally { busy = false; buttons.forEach(b => { b.disabled = false; }); }
  }

  let armed = 0;
  async function handle(btn) {
    const a = btn.dataset.action, r = data?.reservations?.find(x => x.id === btn.dataset.id);
    if (a === 'res-open') { day = today(); ctx.setView('reservas'); }
    else if (a === 'res-day') { day = btn.dataset.day; ctx.repaint(); }
    else if (a === 'res-new') openForm();
    else if (a === 'res-edit' && r) openForm(r);
    else if (a === 'res-save') await saveForm(btn.dataset.force === '1');
    else if (a === 'res-status' && r) await act({ op:'status', id:r.id, status:btn.dataset.status, noShow:btn.dataset.noshow === '1' }, btn.dataset.noshow ? 'Anotado: no ha venido' : `Reserva ${STATUS[btn.dataset.status].toLowerCase()}`);
    else if (a === 'res-seat' && r) openSeat(r);
    else if (a === 'res-seat-now' && r) { if (await act({ op:'seat', id:r.id, tableId:btn.dataset.tableId }, `${r.customer_name}, mesa ${btn.dataset.tableId}`)) { ctx.closeModal(); ctx.openTable(btn.dataset.tableId); } }
    else if (a === 'res-table') ctx.openTable(btn.dataset.tableId);
    else if (a === 'res-pin') { localStorage.setItem(pinKey(), ($('#resPin')?.value || '').replace(/\D/g, '')); await load(); if (needPin) ctx.toast('Ese PIN no es correcto', true); config = null; ctx.repaint(true); }
    else if (a === 'res-dismiss') { try { const out = await call('/retry', { discard:true }); if (config) config = out; await load(); ctx.repaint(); renderConfig($('#main')); } catch (e) { ctx.toast(e.message, true); } }
    else if (a === 'res-config-reload') { config = null; renderConfig($('#main')); }
    else if (a === 'res-connect') await configCall('/config', { url:$('#lkUrl').value, key:$('#lkKey').value, email:$('#lkEmail').value, password:$('#lkPass').value, appUrl:$('#lkApp').value, ...($('#lkPin').value ? { pin:$('#lkPin').value } : {}) }, 'Conectado con Lovable');
    else if (a === 'res-disconnect') { if (Date.now() - armed > 4000) { armed = Date.now(); btn.textContent = 'Pulsa otra vez para desconectar'; } else { armed = 0; await configCall('/config', { clear:true }, 'Desconectado. Las reservas siguen en Lovable.'); } }
    else if (a === 'res-sync') await configCall('/sync', {}, c => c.sync.error || 'Sincronizado');
    else if (a === 'res-retry') await configCall('/retry', {}, c => c.failures.length ? 'Algunas siguen sin poder enviarse' : 'Enviado');
    else if (a === 'res-create') await configCall('/create-missing', { kind:btn.dataset.kind }, c => `Creados en Lovable: ${c.created}`);
    else if (a === 'res-toggle-all') { keepDraft(); showAllDishes = !showAllDishes; renderConfig($('#main')); }
    return true;
  }

  function init(options) {
    ctx = options;
    document.addEventListener('change', async event => {
      const el = event.target;
      if (el.id === 'resDay' && el.value) { day = el.value; ctx.repaint(); }
      else if (el.dataset?.resTable) { const id = el.dataset.resTable; el.blur(); await act({ op:'table', id, table_id:el.value || null }, el.value ? 'Mesa asignada' : 'Mesa quitada'); }
      else if (el.dataset?.resMap) await configCall('/map', { kind:el.dataset.resMap, id:el.dataset.id, remote:el.value || null }, 'Vínculo guardado');
    });
    // Pegar el .env entero en el primer campo rellena la dirección y la clave.
    document.addEventListener('paste', event => {
      if (!['lkUrl', 'lkKey'].includes(event.target?.id)) return;
      const text = event.clipboardData?.getData('text') || '', get = k => text.match(new RegExp(`${k}\\s*=\\s*["']?([^"'\\s]+)`))?.[1];
      const url = get('SUPABASE_URL'), key = get('SUPABASE_PUBLISHABLE_KEY');
      if (!url && !key) return;
      event.preventDefault();
      if (url) $('#lkUrl').value = url; if (key) $('#lkKey').value = key;
    });
    load();
    setInterval(() => { if (!document.hidden) load(); }, 30000);
  }
  window.KouzinaReservas = { init, load, enabled, moduleOn, render, renderConfig, handle, tableBadge, tableNote, salonNote, linked:() => Boolean(data?.linked) };
})();
