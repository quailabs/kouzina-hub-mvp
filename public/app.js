(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const params = new URLSearchParams(location.search);
  const shop = (params.get('shop') || 'el-rincon').trim().toLowerCase().replace(/[^a-z0-9-]/g, '') || 'el-rincon';
  const tableParam = params.get('mesa') || params.get('table');
  const loyaltyMode = params.get('fidelidad') === '1';
  const customerMode = loyaltyMode || params.get('pedido') === '1' || Boolean(tableParam) || params.get('llevar') === '1';
  // Cliente para el que se sacó este ejecutable (fabrica/). null en la web y en el instalador genérico.
  const PERFIL = window.KOUZINA_PERFIL || null;
  // Pestaña → módulo del perfil. Todo módulo está encendido salvo que el perfil diga lo contrario.
  const MODULE_OF = { kitchen:'cocina', menu:'carta', owner:'control', sales:'informes', closings:'informes', management:'informes', inventory:'inventario', purchasing:'compras', fiscal:'facturacion', ai:'ia', 'reservas-config':'reservas' };
  const moduleOn = id => PERFIL?.modulos?.[MODULE_OF[id] || id]?.activo !== false;
  const currency = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
  const money = value => currency.format(Number(value || 0));
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[ch]));
  // Los campos con decimales son de texto: con type="number", un navegador en inglés convertía
  // «12,50» en 1250. `numberText` los escribe con coma y `readNumber` los lee.
  const { parseNumber, parseMoney } = window.KouzinaVentas;
  const numberText = value => value === '' || value == null || Number.isNaN(Number(value)) ? '' : String(value).replace('.', ',');
  class BadNumber extends Error {}
  function readNumber(field, empty = 0) {
    const n = parseNumber(field?.value);
    if (Number.isNaN(n)) throw Object.assign(new BadNumber(`«${field.value}» no es un número. Escríbelo así: 12,50.`), { field });
    return n ?? empty;
  }
  const timeAgo = timestamp => {
    const mins = Math.max(0, Math.floor((Date.now() - Number(timestamp || Date.now())) / 60000));
    if (mins < 1) return 'Ahora';
    if (mins < 60) return `Hace ${mins} min`;
    return `Hace ${Math.floor(mins / 60)} h`;
  };

  const DEFAULT_MENU = [
    { id:'desayunos', name:'Desayunos', icon:'☀️', items:[
      { id:'tostada', name:'Tostada con tomate', description:'Pan tostado, tomate y aceite de oliva.', price:2.20, modifiers:[{id:'singluten',name:'Pan sin gluten',price:1.00},{id:'mantequilla',name:'Extra mantequilla',price:.40},{id:'jamon',name:'Jamón york extra',price:.90}] },
      { id:'desayuno-chico', name:'Mi desayuno', description:'Tostada, café y zumo.', price:4.50, modifiers:[] }
    ]},
    { id:'comidas', name:'Comidas', icon:'🍽️', items:[
      { id:'menu-dia', name:'Menú del día', description:'Elige un primero, un segundo y un postre. Bebida incluida.', price:13.50, kind:'package', courses:[{id:'primero',name:'Primer plato',required:true,options:[{id:'sopa',name:'Sopa del día',supplement:0,available:true},{id:'ensalada',name:'Ensalada mixta',supplement:0,available:true},{id:'torreznos',name:'Torreznos',supplement:1.5,available:true}]},{id:'segundo',name:'Segundo plato',required:true,options:[{id:'cocido',name:'Cocido completo',supplement:0,available:true},{id:'pollo',name:'Pollo asado',supplement:0,available:true},{id:'merluza',name:'Merluza a la plancha',supplement:1.5,available:true}]},{id:'postre',name:'Postre',required:true,options:[{id:'fruta',name:'Fruta de temporada',supplement:0,available:true},{id:'flan',name:'Flan casero',supplement:0,available:true},{id:'tarta',name:'Tarta de la casa',supplement:1,available:true}]}] },
      { id:'ensalada', name:'Ensalada de la casa', description:'Ensalada fresca con ingredientes de temporada.', price:7.00, modifiers:[{id:'sinqueso',name:'Sin queso',price:0},{id:'extrapollo',name:'Extra pollo',price:1.50}] }
    ]},
    { id:'bebidas', name:'Bebidas', icon:'🥤', items:[
      { id:'refresco', name:'Refresco', description:'Consulta las variedades disponibles.', price:2.00, modifiers:[{id:'hielo',name:'Con hielo',price:0},{id:'sinhielo2',name:'Sin hielo',price:0}] },
      { id:'cerveza', name:'Cerveza', description:'', price:2.30, modifiers:[] }
    ]},
    { id:'cafes', name:'Cafés', icon:'☕', items:[
      { id:'cafe', name:'Café', description:'Café recién hecho.', price:1.50, modifiers:[{id:'doble',name:'Doble',price:.60},{id:'leche-avena',name:'Leche de avena',price:.40}] }
    ]},
    { id:'postres', name:'Postres', icon:'🍰', items:[
      { id:'tarta', name:'Tarta de la casa', description:'Pregunta por el sabor del día.', price:3.50, modifiers:[] }
    ]}
  ];

  const DEFAULT_TABLES = [
    ...['B1','B2','B3','B4','B5','B6'].map((id, i) => ({ id, area:'Sala', sort:i })),
    ...Array.from({length:10}, (_, i) => ({ id:`M${i+1}`, area:'Terraza', sort:i }))
  ];

  const DEFAULT_INVENTORY = [
    { id:'queso', name:'Queso curado', unit:'raciones', quantity:150, expiry:'2026-12-28', opened:'2026-12-26', postOpenDays:5, avgPerDay:40 },
    { id:'jamon', name:'Jamón york', unit:'raciones', quantity:60, expiry:'2026-12-15', opened:'2026-12-10', postOpenDays:4, avgPerDay:18 }
  ];

  const storageKey = `kouzina:${shop}:state`;
  const queueKey = `kouzina:${shop}:queue`;
  let state = loadLocalState();
  let view = customerMode ? 'order' : 'salon';
  let edition = 'team';
  let activeCategory = null;
  let cart = [];
  let selectedMods = {};
  let packageSelections = {};
  let editingPackageId = null;
  let activeTable = tableParam || null;
  let socket = null;
  let kitchenFilter = 'all';
  let menuExpanded = false;
  let modalTable = null;
  let staffTableMode = false;
  let syncBusy = false;
  let offline = !navigator.onLine;

  function defaultState() {
    return { menu: structuredClone(DEFAULT_MENU), tables: structuredClone(DEFAULT_TABLES), orders: [], paid: [], calls: [], inventory: structuredClone(DEFAULT_INVENTORY), recipes:[], expenses:[], settings:{ instantPaymentAll:true }, updatedAt: Date.now() };
  }

  // Instant payment: shared with src/worker.js's apply() so the offline mirror below never
  // disagrees with the server about which orders skip the kitchen and go straight to "Listos para cobrar".
  function isInstantMenuItem(itemId) {
    if (state.settings?.instantPaymentAll === true) return true;
    const item = findMenuItem(itemId);
    return Boolean(item && item.instantPayment === true);
  }
  function allItemsInstant(items) {
    return Array.isArray(items) && items.length > 0 && items.every(line => isInstantMenuItem(line.itemId));
  }

  // La categoría elegida puede no estar (otra carta, una que se borró): entonces, la primera.
  const currentCategory = (menu = state.menu) => menu.find(cat => cat.id === activeCategory) || menu[0] || null;
  const counted = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // Al pedir no se ofrecen las categorías vacías.
  const filledMenu = () => state.menu.filter(cat => cat.items.length);

  function loadLocalState() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (saved && Array.isArray(saved.menu) && Array.isArray(saved.tables)) return { ...defaultState(), ...saved };
    } catch (_) {}
    return defaultState();
  }

  function saveLocalState() {
    state.updatedAt = Date.now();
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch (_) {}
  }

  function getQueue() {
    try { return JSON.parse(localStorage.getItem(queueKey) || '[]'); } catch (_) { return []; }
  }
  function setQueue(items) { try { localStorage.setItem(queueKey, JSON.stringify(items)); } catch (_) {} }

  function toast(message, warn = false) {
    const el = document.createElement('div');
    el.className = `toast${warn ? ' is-warn' : ''}`;
    el.textContent = message;
    $('#toastRegion').append(el);
    if ($('#toastRegion').children.length > 3) $('#toastRegion').firstElementChild.remove(); // muchos seguidos tapaban media pantalla
    window.setTimeout(() => el.remove(), warn ? 6000 : 3200);
  }

  function setConnection(online) {
    offline = !online;
    const pill = $('#connectionPill');
    if (!pill) return;
    pill.classList.toggle('is-offline', !online);
    pill.querySelector('span').textContent = online ? 'Conectado' : 'Sin conexión';
    updateHubPill();
  }

  // Nombre del restaurante: el del ejecutable, el que envió su servidor a la nube o el identificador.
  const venueName = () => PERFIL?.nombre || state.settings?.venueName || (shop === 'el-rincon' ? 'El Rincón · Demo' : shop.replace(/-/g, ' '));
  function renderVenue() {
    const product = PERFIL?.marca?.producto || 'Kouzina Hub', name = venueName();
    $('.brand-copy strong').textContent = (PERFIL ? name : product).toUpperCase();
    $('#venueName').textContent = (PERFIL ? product : name).toUpperCase();
    document.title = PERFIL ? `${name} · ${product}` : `${product} | ${name}`;
  }

  function updateHeader() {
  document.body.classList.toggle('customer-mode', customerMode);
  renderVenue();
  $('#editionSwitch').hidden = customerMode;
  $('#topActions').hidden = customerMode;

  const commonTabs = [
    { id: 'salon', label: 'Salón y mesas' },
    { id: 'kitchen', label: 'Cocina y caja' },
    { id: 'menu', label: 'Carta' }
  ];
  // Solo si el local tiene enlazado su proyecto de reservas (docs/RESERVAS.md).
  if (window.KouzinaReservas?.enabled()) commonTabs.splice(1, 0, { id: 'reservas', label: 'Reservas' });

  // Primero lo del día a día (sala, cocina, carta); la gestión después y la configuración al final.
  // Las secciones con subpestañas agrupan vistas que van juntas.
  const ownerTabs = [
    { id: 'owner', label: 'Control básico' },
    { id: 'sales', label: 'Informes', group: 'informes' },
    { id: 'inventory', label: 'Inventario y compras', group: 'stock' },
    { id: 'marketing', label: 'Marketing' },
    { id: 'hardware', label: 'Configuración', group: 'config' }
  ];

  const tabs = (edition === 'owner' ? [...commonTabs, ...ownerTabs] : commonTabs).filter(tab => tab.group ? subViews(tab.group).length : moduleOn(tab.id));

  $('#topNav').innerHTML = customerMode ? '' : tabs.map(tab => {
    const active = tab.group ? VIEW_GROUPS[tab.group].some(sub => sub.id === view) : view === tab.id;
    const target = tab.group ? (lastSubView[tab.group] || subViews(tab.group)[0].id) : tab.id;
    return `<button type="button" class="nav-btn ${active ? 'is-active' : ''}" data-view="${target}">${tab.label}</button>`;
  }).join('');

  $$('.edition-btn').forEach(btn =>
    btn.classList.toggle('is-active', btn.dataset.edition === edition)
  );
  }

  const VIEW_GROUPS = {
    informes: [{ id: 'sales', label: 'Ventas' }, { id: 'closings', label: 'Cortes de caja' }, { id: 'management', label: 'Gastos y reposición' }],
    stock: [{ id: 'inventory', label: 'Inventario + IA' }, { id: 'purchasing', label: 'Compras y márgenes' }],
    config: [{ id: 'hardware', label: 'Hardware e impresoras' }, { id: 'fiscal', label: 'Facturación' }, { id: 'ai', label: 'IA' }, { id: 'reservas-config', label: 'Reservas e inventario' }]
  };
  const subViews = group => VIEW_GROUPS[group].filter(sub => moduleOn(sub.id));
  const lastSubView = {};
  function groupOf(id) { return Object.keys(VIEW_GROUPS).find(g => VIEW_GROUPS[g].some(sub => sub.id === id)); }
  function renderSubnav() {
    const group = groupOf(view);
    if (!group || edition !== 'owner') return;
    lastSubView[group] = view;
    $('#main > .subnav')?.remove(); // Ventas y Cortes no se repintan enteras
    const bar = document.createElement('div');
    bar.className = 'subnav';
    bar.innerHTML = subViews(group).map(sub => `<button type="button" class="subnav-btn ${sub.id === view ? 'is-active' : ''}" data-view="${sub.id}">${sub.label}</button>`).join('');
    $('#main').prepend(bar);
  }

  function setView(next) {
    view = moduleOn(next) ? next : 'salon';
    updateHeader();
    render();
  }

  function getOrdersForTable(tableId) { return state.orders.filter(order => order.tableId === tableId && order.status !== 'paid'); }
  function tableStatus(tableId) {
    const orders = getOrdersForTable(tableId);
    if (!orders.length) return 'free';
    if (orders.some(order => order.status === 'ready')) return 'ready';
    if (orders.some(order => order.status === 'preparing')) return 'busy';
    return 'new';
  }
  function tableTotal(tableId) { return getOrdersForTable(tableId).reduce((sum, order) => sum + Number(order.remainingTotal ?? order.total ?? 0), 0); }

  function render() {
    stale = false;
    renderVenue();
    if (loyaltyMode) window.KouzinaLoyalty?.renderCustomer($('#main'));
    else if (customerMode) renderCustomerOrder();
    else if (view === 'salon') renderSalon();
    else if (view === 'kitchen') renderKitchen();
    else if (view === 'menu') renderMenuAdmin();
    else if (view === 'reservas') window.KouzinaReservas?.render($('#main'));
    else if (view === 'reservas-config' && edition === 'owner') window.KouzinaReservas?.renderConfig($('#main'));
    else if (view === 'owner') renderOwner();
    else if (view === 'inventory') renderInventory();
    else if (view === 'sales' && edition === 'owner') window.KouzinaVentas?.renderSales($('#main'));
    else if (view === 'closings' && edition === 'owner') window.KouzinaVentas?.renderClosings($('#main'));
    else if (view === 'management' && edition === 'owner') renderManagement();
    else if (view === 'purchasing' && edition === 'owner') renderPurchasing();
    else if (view === 'marketing' && edition === 'owner') window.KouzinaLoyalty?.renderMarketing($('#main'));
    else if (view === 'hardware' && edition === 'owner') renderHardware();
    else if (view === 'fiscal' && edition === 'owner') renderFiscal();
    else if (view === 'ai' && edition === 'owner') renderAiSettings();
    else renderSalon();
    if (!customerMode && !loyaltyMode) renderSubnav();
    if (!customerMode) { window.KouzinaVentas?.refresh(); setTimeout(autoPrintKitchen, 0); }
  }

  // Lo que llega de otro aparato, o al volver a la ventana, repinta la pantalla. Si se está
  // rellenando un formulario se espera a que termine: antes se borraba lo escrito.
  const FORM_VIEWS = ['inventory', 'management', 'purchasing', 'fiscal', 'ai', 'reservas', 'order'];
  const OWN_VIEWS = ['hardware', 'marketing', 'reservas-config']; // guardan el formulario entero: solo se repintan al entrar o al guardar
  let stale = false;
  const edited = field => ['checkbox', 'radio'].includes(field.type) ? field.checked !== field.defaultChecked
    : field.tagName === 'SELECT' ? field.selectedIndex !== Math.max(0, [...field.options].map(option => option.defaultSelected).lastIndexOf(true))
    : field.type !== 'file' && field.value !== field.defaultValue;
  const isEdited = root => $$('input, select, textarea', root).some(edited);
  const filling = () => FORM_VIEWS.includes(view) && (isEdited($('#main')) || Boolean(document.activeElement?.matches('#main input:not([type=checkbox]):not([type=radio]), #main select, #main textarea')));
  async function renderRemote() {
    await pressing;
    if (OWN_VIEWS.includes(view)) { setTimeout(autoPrintKitchen, 0); return; }
    if (!filling()) { render(); return; }
    stale = true;
    window.KouzinaVentas?.refresh(); setTimeout(autoPrintKitchen, 0);
  }
  document.addEventListener('focusout', () => setTimeout(() => { if (stale && !filling()) render(); }, 0));
  // Si la pantalla cambia entre que el dedo (o el ratón) baja y sube, el toque se pierde: se
  // espera a que suba, un segundo como mucho.
  let pressing = null, lift = () => {}, pressedOn = null;
  document.addEventListener('pointerdown', event => { pressedOn = event.target; pressing ||= new Promise(done => { lift = done; setTimeout(done, 1000); }); }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => setTimeout(() => { pressing = null; lift(); }, 30), true);

  // Cobros de hoy, tal como los guarda el servidor: todas las tablets ven lo mismo. El día
  // empieza a las 4:00, así que lo cobrado de madrugada sigue siendo de la misma noche.
  function paidToday(tableId = null) {
    const start = window.KouzinaVentas.dayStart();
    return (state.paid || []).filter(p => Number(p.paidAt || 0) >= start && (!tableId || p.tableId === tableId));
  }
  // Lo que piden los clientes desde su móvil: se ve en el Salón y en Cocina. Al tocarlo, se quita.
  const callChips = () => state.calls.length ? `<div class="call-list">${state.calls.map(call => `<button class="call-chip" data-dismiss-call="${esc(call.id)}">🔔 ${esc(call.tableId || 'Recogida')} ${esc(call.text || 'pide ayuda')} <span>×</span></button>`).join('')}</div>` : '';
  function renderSalon() {
    const occupied = state.tables.filter(table => tableStatus(table.id) !== 'free').length;
    const pending = state.orders.filter(order => order.status === 'new').length;
    const ready = state.orders.filter(order => order.status === 'ready').length;
    const todayPaid = paidToday().reduce((sum, item) => sum + Number(item.total || 0), 0);
    const areas = [...new Set(state.tables.map(table => table.area || 'Sala'))];
    $('#main').innerHTML = `
      <div class="page-head">
        <div><div class="page-kicker">Panel del equipo</div><h1 class="page-title">Salón y mesas</h1><p class="page-subtitle">Cada mesa es una ventana. Abre una para ver su comanda, consultar el QR o registrar una petición.</p></div>
        <div class="head-actions"><button class="btn" data-action="show-qr-general">▦ Ver QR de carta</button><button class="btn btn-primary" data-action="add-table">＋ Nueva mesa</button></div>
      </div>
      <div class="summary-strip">
        <div class="summary-card"><div><span>Mesas ocupadas</span><strong>${occupied}<small style="font-size:12px;color:var(--muted);font-weight:600"> / ${state.tables.length}</small></strong></div><div class="summary-icon">▦</div></div>
        <div class="summary-card"><div><span>Pedidos nuevos</span><strong>${pending}</strong></div><div class="summary-icon">⌑</div></div>
        <div class="summary-card"><div><span>Listos para cobrar</span><strong>${ready}</strong></div><div class="summary-icon">✓</div></div>
        <div class="summary-card"><div><span>Cobrado hoy</span><strong>${money(todayPaid)}</strong></div><div class="summary-icon">€</div></div>
      </div>
      ${previousShopNote()}
      ${callChips()}
      ${window.KouzinaReservas?.salonNote() || ''}
      ${areas.map(area => {
        const tables = state.tables.filter(table => (table.area || 'Sala') === area).sort((a,b) => (a.sort ?? 0) - (b.sort ?? 0));
        return `<section class="area-block"><div class="area-head"><div class="area-title"><i class="area-dot"></i>${esc(area)} <small>${tables.length} mesas</small></div><button class="btn btn-small" data-action="add-table" data-area="${esc(area)}">＋ Añadir aquí</button></div>
          <div class="table-grid">${tables.map(table => {
            const status = tableStatus(table.id);
            const css = status === 'free' ? '' : status === 'ready' ? 'is-ready' : 'is-busy';
            const label = status === 'free' ? 'Libre' : status === 'ready' ? 'Listo' : status === 'busy' ? 'En preparación' : 'Pedido nuevo';
            return `<button class="table-window ${css}" type="button" data-table="${esc(table.id)}">
              <div class="window-bar"><span class="window-dots"><i></i><i></i><i></i></span><span>${esc(table.id)}</span><span class="window-area">${esc(area.toUpperCase())}</span></div>
              <div class="window-card-body"><div class="window-main"><span class="table-number">${esc(table.id)}</span><span class="table-symbol">${status === 'free' ? '▦' : status === 'ready' ? '✓' : '◷'}</span></div><div class="window-bottom"><span class="table-state">${label}</span><span class="table-total">${money(tableTotal(table.id))}</span></div>${window.KouzinaReservas?.tableBadge(table.id) || ''}</div>
            </button>`;
          }).join('')}</div></section>`;
      }).join('')}
      ${offline ? '<div class="inline-note">⚠️ <span><strong>Modo sin conexión.</strong> Puedes seguir consultando la carta y guardar pedidos en este dispositivo. Se sincronizarán al recuperar internet.</span></div>' : '<div class="inline-note">✦ <span><strong>Consejo:</strong> usa el QR de cada mesa para que el pedido llegue aquí y a cocina sin esperar al camarero.</span></div>'}
    `;
  }

  // Lo que ha pedido este cliente se guarda en su móvil: su código de recogida y el estado del
  // pedido siguen ahí aunque el local trabaje a la vez, se recargue la página o se cierre.
  const CANCEL_MS = 45000; // como en src/worker.js
  const mineKey = `kouzina:${shop}:mis-pedidos`;
  const readMine = () => { try { return JSON.parse(localStorage.getItem(mineKey)) || []; } catch (_) { return []; } };
  const saveMine = list => { try { localStorage.setItem(mineKey, JSON.stringify(list)); } catch (_) {} };
  let shownOrder = null, countdown = 0;
  function myOrders() {
    const waiting = new Set(getQueue().filter(a => a.type === 'order.create').map(a => a.order.id)), saved = readMine();
    const open = saved.map(o => ({ ...o, live:state.orders.find(x => x.id === o.id), waiting:waiting.has(o.id) })).filter(o => o.live || o.waiting);
    if (open.length < saved.length) saveMine(saved.filter(o => open.some(x => x.id === o.id))); // cobrados o cancelados
    return open;
  }
  function myOrderStatus(o) {
    if (o.waiting) return ['Pendiente de enviar', 'Está guardado en este móvil y se enviará solo en cuanto vuelva la conexión.'];
    if (o.live.status !== 'ready') return ['En cocina', 'Tu pedido ya está en cocina. Aquí verás cuándo está listo.'];
    if (o.live.instant) return ['Recibido', 'El equipo ya tiene tu pedido. Se paga en caja.'];
    return ['Listo', o.code ? 'Ya puedes recogerlo con tu código.' : 'Tu pedido ya ha salido de cocina.'];
  }
  function renderMyOrder(o) {
    clearInterval(countdown);
    const paid = state.paid.some(p => p.id === shownOrder.id || p.orderIds?.includes(shownOrder.id));
    const [status, text] = o ? myOrderStatus(o) : paid ? ['Cobrado', 'Tu pedido ya está cobrado. ¡Hasta pronto!'] : ['Cerrado', 'Este pedido ya no está activo. Si no lo esperabas, pregunta al equipo.'];
    const secondsLeft = () => Math.ceil((shownOrder.at + CANCEL_MS - Date.now()) / 1000);
    const canCancel = o && (o.waiting || (secondsLeft() > 0 && !o.live.splitPaidCount && (o.live.instant || !o.live.items.some(i => i.done))));
    $('#main').innerHTML = `<div class="customer-header"><div><div class="page-kicker">Tu pedido · ${esc(status)}</div><h1 class="page-title">¡Gracias!</h1><p class="page-subtitle">${esc(text)}</p></div><div class="customer-table-label">${esc(shownOrder.table === 'Para recoger' ? shownOrder.table : `Mesa ${shownOrder.table}`)}</div></div>
      <div class="panel" style="margin-top:16px">${shownOrder.code ? `<div class="detail-row"><span>Tu código de recogida</span><strong style="font-size:24px;letter-spacing:.12em">${esc(shownOrder.code)}</strong></div><p class="panel-intro">Cuando llegues al local, introduce este código en el tótem de recogida.</p>` : ''}
        <div class="detail-row"><span>Referencia</span><strong>${esc(shownOrder.id.slice(-6).toUpperCase())}</strong></div>
        ${shownOrder.cart.map(line => `<div class="cart-line"><div><strong>${esc(line.qty)} × ${esc(line.name)}</strong>${line.modifiers.length ? `<small>${esc(line.modifiers.join(', '))}</small>` : ''}</div><strong>${money(line.total * line.qty)}</strong></div>`).join('')}
        <div class="cart-total"><span>Total</span><span>${money(shownOrder.total)}</span></div>
        ${canCancel && !o.waiting ? `<div class="detail-row"><span>Tiempo para cambiarlo</span><strong id="cancelCountdown">${secondsLeft()} s</strong></div>` : ''}
        <div class="modal-actions">${canCancel ? `<button class="btn" data-action="cancel-order" data-id="${esc(shownOrder.id)}">Cancelar o cambiar</button>` : o ? '<button class="btn" data-action="call-waiter">🔔 Llamar al equipo</button>' : ''}<button class="btn btn-primary" data-action="new-order">Ver la carta</button></div></div>`;
    if (canCancel && !o.waiting) countdown = setInterval(() => {
      const box = $('#cancelCountdown'), left = secondsLeft();
      if (box && left > 0) { box.textContent = `${left} s`; return; }
      clearInterval(countdown); if (box) render();
    }, 500);
  }
  async function cancelMyOrder(id) {
    const mine = myOrders().find(o => o.id === id);
    if (!mine) { render(); return; }
    if (mine.waiting) { setQueue(getQueue().filter(a => a.order?.id !== id)); state.orders = state.orders.filter(o => o.id !== id); saveLocalState(); }
    else {
      const result = offline ? { offline:true } : await commit({ type:'order.cancel', id });
      if (result.offline) { toast('No hay conexión: avisa al equipo para cancelarlo.', true); return; }
      if (result.error) { toast(`${result.serverError || 'No se ha podido cancelar'}. Avisa al equipo.`, true); return; }
    }
    saveMine(readMine().filter(o => o.id !== id));
    cart = mine.cart; shownOrder = null; render();
    toast('Pedido cancelado. Lo tienes en la cesta por si quieres cambiarlo.');
  }

  function renderCustomerOrder() {
    const mine = myOrders();
    if (shownOrder) { renderMyOrder(mine.find(o => o.id === shownOrder.id)); return; }
    const currentTable = activeTable ? state.tables.find(table => table.id === activeTable) : null;
    const title = currentTable ? `Mesa ${currentTable.id}` : 'Pedido para recoger';
    const categories = filledMenu(), category = currentCategory(categories);
    if (!category) { $('#main').innerHTML = '<div class="empty-state">Todavía no hay productos en la carta.</div>'; return; }
    const visibleItems = category.items || [];
    $('#main').innerHTML = `
      <section class="customer-header"><div><div class="page-kicker">${staffTableMode ? 'Nuevo pedido · Equipo' : 'Carta digital · '+esc(venueName())}</div><h1 class="page-title">${staffTableMode ? 'Mesa '+esc(activeTable) : '¿Qué te apetece?'}</h1><p class="page-subtitle">${staffTableMode ? 'Selecciona los productos y confirma para enviarlos directamente a cocina.' : 'Elige una categoría, personaliza tu plato y confirma el pedido cuando esté listo.'}</p></div><div class="customer-table-label">${esc(title)}</div></section>
      ${mine.map(o => `<button type="button" class="res-strip" data-action="my-order" data-id="${esc(o.id)}">🧾 <span><strong>Tu pedido${o.code ? ` · código ${esc(o.code)}` : ''}</strong><br>${esc(myOrderStatus(o)[0])} · ${money(o.total)}</span><span>Ver →</span></button>`).join('')}
      <div class="menu-section-head"><h2>Explora la carta</h2><span class="mod-label">${counted(categories.length, 'categoría', 'categorías')}</span></div>
      <div class="category-grid">${categories.map(cat => `<button type="button" class="category-tile ${cat.id === category.id ? 'is-active' : ''}" data-category="${esc(cat.id)}"><span class="category-icon">${esc(cat.icon || '🍴')}</span><span><span class="category-name">${esc(cat.name)}</span><span class="category-meta">${cat.items.filter(item => item.available !== false).length} opciones</span></span></button>`).join('')}</div>
      ${staffTableMode ? '' : renderReelsLauncher()}
      <section><div class="menu-section-head"><h2>${esc(category.name)}</h2><span class="mod-label">${counted(visibleItems.length, 'producto', 'productos')}</span></div>
        <div class="menu-grid">${visibleItems.map(item => renderMenuItem(item, true)).join('') || '<div class="empty-state">No hay productos en esta categoría.</div>'}</div>
      </section>
      ${staffTableMode ? '<div class="inline-note">El QR de captura sigue disponible para los clientes.</div>' : '<div class="inline-note">🔔 <span>¿Necesitas ayuda? Usa <strong>Llamar al equipo</strong>. Tu pedido no se enviará hasta que pulses confirmar.</span><button class="btn btn-small" data-action="call-waiter">Llamar al equipo</button></div>'}
      ${cart.length ? `<div class="cart-dock"><div class="cart-dock-inner"><div class="cart-summary"><strong>${cart.reduce((sum,item)=>sum+item.qty,0)} artículos · ${money(cartTotal())}</strong><span>Revisa tu pedido antes de enviarlo</span></div><button class="btn btn-primary cart-open" data-action="${staffTableMode ? 'confirm-order' : 'open-cart'}">${staffTableMode ? 'Confirmar y enviar a cocina' : 'Ver pedido →'}</button></div></div>` : ''}
    `;
  }

  function recipeCost(recipe, inventory=state.inventory) {
    return (recipe.ingredients||[]).reduce((sum,line)=>sum+(lineCostClient(line,inventory)||0),0);
  }
  function recipeAllergens(recipe) {
    return [...new Set((recipe.ingredients||[]).flatMap(line=>{
      const item=state.inventory.find(i=>i.id===line.inventoryId);
      return item?.allergens?.map(a=>a.label||a.id)||[];
    }))];
  }
  function openRecipeEditor(menuItemId) {
    const menuItem=findMenuItem(menuItemId); if(!menuItem) return;
    const recipe=state.recipes?.find(r=>r.menuItemId===menuItemId)||{id:`recipe-${menuItemId}`,menuItemId,name:menuItem.name,servings:1,preparationTime:0,instructions:'',ingredients:[],allergenVerified:false};
    const rows=()=>recipe.ingredients.map((line,index)=>`<div class="form-row recipe-line"><select data-recipe-ingredient="${index}"><option value="">Selecciona ingrediente</option>${state.inventory.map(i=>`<option value="${esc(i.id)}" ${line.inventoryId===i.id?'selected':''}>${esc(i.name)} (${esc(i.unit||'unidades')})</option>`).join('')}</select><input inputmode="decimal" autocomplete="off" data-recipe-quantity="${index}" value="${numberText(line.quantity||'')}" placeholder="Cantidad"><select data-recipe-unit="${index}"><option value="g" ${line.unit==='g'?'selected':''}>g</option><option value="ml" ${line.unit==='ml'?'selected':''}>ml</option><option value="unidad" ${line.unit==='unidad'?'selected':''}>unidad</option><option value="kg" ${line.unit==='kg'?'selected':''}>kg</option><option value="l" ${line.unit==='l'?'selected':''}>L</option></select><button type="button" class="btn btn-small" data-action="recipe-remove-line" data-index="${index}">Eliminar</button></div>`).join('');
    showModal(`<div class="modal-head"><div><h2>Receta · ${esc(menuItem.name)}</h2><p>Define ingredientes y gramaje para una receta estándar.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="form-row"><div class="form-field"><label>Raciones por receta</label><input id="recipeServings" type="number" min="1" value="${recipe.servings||1}"></div><div class="form-field"><label>Preparación (min)</label><input id="recipePrep" type="number" min="0" value="${recipe.preparationTime||0}"></div></div><div class="form-field"><label>Ingredientes y gramajes</label><div id="recipeLines">${rows()||'<div class="inline-note">Añade ingredientes desde el inventario.</div>'}</div><button class="btn btn-small" type="button" data-action="recipe-add-line">＋ Añadir ingrediente</button></div><div class="form-field"><label>Elaboración</label><textarea id="recipeInstructions" rows="3" placeholder="Pasos de preparación…">${esc(recipe.instructions||'')}</textarea></div><div class="inline-note" id="recipeAllergenPreview">Alérgenos vinculados: ${recipeAllergens(recipe).join(', ')||'pendiente de ingredientes'}</div><label class="check-row"><input id="recipeVerified" type="checkbox" ${recipe.allergenVerified?'checked':''}> He verificado receta, sustituciones y posible contaminación cruzada.</label><div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="recipe-save" data-menu-id="${esc(menuItemId)}" data-recipe-id="${esc(recipe.id)}">Guardar receta</button></div></div>`);
  }
  function readRecipeLines() {
    return [...document.querySelectorAll('[data-recipe-ingredient]')].map(select=>{
      const index=Number(select.dataset.recipeIngredient);
      return {inventoryId:select.value,quantity:readNumber(document.querySelector(`[data-recipe-quantity="${index}"]`)),unit:document.querySelector(`[data-recipe-unit="${index}"]`)?.value||'g'};
    }).filter(line=>line.inventoryId&&line.quantity>0);
  }
  function recipeActions(button) {
    if(button.dataset.action==='recipe-add-line'){
      const wrap=$('#recipeLines'); const index=wrap.querySelectorAll('.recipe-line').length;
      const div=document.createElement('div'); div.className='form-row recipe-line';
      div.innerHTML=`<select data-recipe-ingredient="${index}"><option value="">Selecciona ingrediente</option>${state.inventory.map(i=>`<option value="${esc(i.id)}">${esc(i.name)} (${esc(i.unit||'unidades')})</option>`).join('')}</select><input inputmode="decimal" autocomplete="off" data-recipe-quantity="${index}" placeholder="Cantidad"><select data-recipe-unit="${index}"><option value="g">g</option><option value="ml">ml</option><option value="unidad">unidad</option><option value="kg">kg</option><option value="l">L</option></select><button type="button" class="btn btn-small" data-action="recipe-remove-line" data-index="${index}">Eliminar</button>`;
      wrap.append(div); return true;
    }
    if(button.dataset.action==='recipe-remove-line'){button.closest('.recipe-line')?.remove();return true;}
    if(button.dataset.action==='recipe-save'){
      const menuItemId=button.dataset.menuId; const menuItem=findMenuItem(menuItemId);if(!menuItem)return true;
      const lines=readRecipeLines();if(!lines.length){toast('Añade al menos un ingrediente y su cantidad.',true);return true;}
      const recipe={id:button.dataset.recipeId,menuItemId,name:menuItem.name,servings:Math.max(1,Number($('#recipeServings').value||1)),preparationTime:Math.max(0,Number($('#recipePrep').value||0)),instructions:$('#recipeInstructions').value.trim(),ingredients:lines,allergenVerified:$('#recipeVerified').checked===true,updatedAt:Date.now()};
      const recipes=[...(state.recipes||[]).filter(r=>r.menuItemId!==menuItemId),recipe];
      commit({type:'recipes.update',recipes}).then(()=>{closeModal();toast('Receta guardada');});
      return true;
    }
    return false;
  }

  // Lo marcado en el producto y, si su receta está verificada, lo que llevan sus ingredientes.
  function menuAllergenInfo(menuItemId) {
    const own=findMenuItem(menuItemId)?.allergens, recipe=recipeAllergenInfo(menuItemId);
    if(!Array.isArray(own)) return recipe;
    return {status:'verified',labels:allergenLabels([...own,...recipe.labels.map(x=>x.id)])};
  }
  function recipeAllergenInfo(menuItemId) {
    const recipe=(state.recipes||[]).find(r=>r.menuItemId===menuItemId);
    if(!recipe) return {status:'missing',labels:[]};
    const linked=(recipe.ingredients||[]).map(line=>state.inventory.find(i=>i.id===line.inventoryId)).filter(Boolean);
    if(!linked.length||!recipe.allergenVerified||linked.some(i=>i.allergenVerified!==true)) return {status:'pending',labels:[]};
    return {status:'verified',labels:allergenLabels(linked.flatMap(i=>i.allergens||[]))};
  }

  function renderAllergenBadges(info) {
    if(info.status!=='verified') return '<span class="allergen-status is-pending">Alérgenos por verificar</span>';
    if(!info.labels.length) return '<span class="allergen-status is-clear">Sin alérgenos declarados</span>';
    return '<div class="allergen-badges" aria-label="Alérgenos del plato">'+info.labels.map(({short,label})=>`<span class="allergen-badge" title="${esc(label)}">${esc(short)}</span>`).join('')+'</div>';
  }

  function renderMenuItem(item, customer = false) {
    const unavailable = item.available === false;
    const selected = selectedMods[item.id] || [];
    const allergenInfo=menuAllergenInfo(item.id);
    const allergenMarkup='<div class="menu-allergen-block"><span class="mod-label">ALÉRGENOS</span>'+renderAllergenBadges(allergenInfo)+'</div>';
    const modifiers = (item.modifiers || []).map(mod => `<button type="button" class="mod-option ${selected.includes(mod.id) ? 'is-selected' : ''}" data-modifier="${esc(mod.id)}" data-item="${esc(item.id)}">${esc(mod.name)}${Number(mod.price) > 0 ? ` (+${money(mod.price)})` : ''}</button>`).join('');
    const courses=(item.kind==='package'?item.courses||[]:[]).map(course=>{const chosen=packageSelections[item.id]?.[course.id]||'';return `<div class="form-field"><label>${esc(course.name)} ${course.required===false?'(opcional)':''}</label><select data-package-course="${esc(course.id)}" data-package-item="${esc(item.id)}"><option value="">${course.required===false?'Sin seleccionar':'Selecciona una opción'}</option>${(course.options||[]).filter(o=>o.available!==false).map(o=>`<option value="${esc(o.id)}" ${chosen===o.id?'selected':''}>${esc(o.name)}${Number(o.supplement)>0?` (+${money(o.supplement)})`:''}</option>`).join('')}</select></div>`;}).join('');
    return `<article class="menu-item ${unavailable ? 'is-unavailable' : ''} ${hasMedia(item) ? 'has-media' : ''}">${customer && !staffTableMode ? renderMenuMedia(item) : ''}<div class="menu-item-top"><div><h3>${esc(item.name)} ${item.kind==='package'?'<span class="mod-label">MENÚ POR TIEMPOS</span>':''}</h3>${item.description ? `<p>${esc(item.description)}</p>` : ''}</div><span class="menu-price">${money(item.price)}</span></div>${courses ? `<div class="package-courses">${courses}</div>`:''}${modifiers ? `<div><span class="mod-label">Personaliza si lo necesitas</span><div class="mod-group">${modifiers}</div></div>`:''}${allergenMarkup}${customer && staffTableMode && !unavailable ? renderSpecialExtra(item) : ''}<div class="menu-item-foot"><span class="mod-label">${unavailable?'No disponible hoy':item.kind==='package'?'Precio base + suplementos':customer?'Preparado al momento':'Precio de carta'}</span>${customer ? `<button type="button" class="btn btn-primary btn-small" data-add-item="${esc(item.id)}" ${unavailable ? 'disabled' : ''}>Añadir +</button>`:''}</div></article>`;
  }

  // Extra especial al tomar nota: el camarero escribe qué es y cuánto cuesta
  // («con 3 bogavantes», «doble huevo»…). Opcionalmente se guarda en la carta.
  function renderSpecialExtra(item) {
    return `<details class="special-extra" data-special-item="${esc(item.id)}"><summary>＋ Extra especial</summary>
      <div class="special-extra-row"><input class="special-name" maxlength="60" placeholder="Ej.: con 3 bogavantes"><input class="special-price" inputmode="decimal" placeholder="€" aria-label="Precio del extra"><button type="button" class="btn btn-primary btn-small" data-action="special-extra-add" data-item="${esc(item.id)}">Añadir</button></div>
      <label class="checkbox-line special-save"><input type="checkbox" class="special-keep"> Guardar este extra en la carta para este plato</label></details>`;
  }
  async function addSpecialExtra(button) {
    const box = button.closest('[data-special-item]'); const itemId = button.dataset.item; const item = findMenuItem(itemId);
    if (!box || !item) return;
    const name = box.querySelector('.special-name').value.trim();
    const price = readNumber(box.querySelector('.special-price'));
    if (!name) { toast('Escribe qué lleva el extra', true); box.querySelector('.special-name').focus(); return; }
    if (box.querySelector('.special-keep').checked) {
      const mods = [...(item.modifiers || []).filter(m => m.name.toLowerCase() !== name.toLowerCase()), { name, price }];
      const r = await commit({ type:'menu.modifiers.set', id:itemId, modifiers:mods });
      if (r?.error) { toast('No se pudo guardar el extra en la carta', true); }
    }
    addItem(itemId, { name, price });
  }
  function openExtrasEditor(itemId) {
    const item = findMenuItem(itemId); if (!item) return;
    const rows = (item.modifiers || []).length ? item.modifiers : [{ name:'', price:0 }];
    const row = m => `<div class="extras-row"><input class="extras-name" maxlength="60" value="${esc(m.name || '')}" placeholder="Ej.: Doble huevo" data-id="${esc(m.id || '')}"><input class="extras-price" inputmode="decimal" value="${numberText(m.price || '')}" placeholder="0,00 €"><button type="button" class="btn btn-small" data-action="extras-row-remove" title="Quitar">✕</button></div>`;
    showModal(`<div class="modal-head"><div><h2>Extras · ${esc(item.name)}</h2><p>Lo que se puede añadir a este plato, con su precio. Aparecen al tomar nota y en la carta QR. Precio 0 para cambios sin coste («sin cebolla»).</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div id="extrasRows" data-item="${esc(itemId)}">${rows.map(row).join('')}</div>
      <div class="modal-actions" style="justify-content:space-between"><button class="btn" data-action="extras-row-add">＋ Otro extra</button><button class="btn btn-primary" data-action="extras-save">Guardar extras</button></div>`);
    openExtrasEditor.row = row;
  }
  async function extrasActions(button) {
    const a = button.dataset.action;
    if (a === 'menu-extras') { openExtrasEditor(button.dataset.menuId); return true; }
    if (a === 'extras-row-add') { $('#extrasRows')?.insertAdjacentHTML('beforeend', openExtrasEditor.row({ name:'', price:0 })); $('#extrasRows .extras-row:last-child .extras-name')?.focus(); return true; }
    if (a === 'extras-row-remove') { button.closest('.extras-row')?.remove(); return true; }
    if (a === 'extras-save') {
      const box = $('#extrasRows'); if (!box) return true;
      const modifiers = [...box.querySelectorAll('.extras-row')].map(r => ({ id:r.querySelector('.extras-name').dataset.id || '', name:r.querySelector('.extras-name').value.trim(), price:readNumber(r.querySelector('.extras-price')) })).filter(m => m.name);
      const r = await commit({ type:'menu.modifiers.set', id:box.dataset.item, modifiers });
      if (r?.error) { toast(`No se pudieron guardar: ${r.serverError || 'error'}`, true); return true; }
      closeModal(); toast('Extras guardados'); return true;
    }
    if (a === 'special-extra-add') { await addSpecialExtra(button); return true; }
    return false;
  }

  function renderMenuAdmin() {
    const category = currentCategory();
    const empty = (title, text) => `<div class="empty-state"><strong>${title}</strong>${text}<p><button class="btn btn-primary" data-action="menu-item-new">＋ Nuevo producto</button></p></div>`;
    $('#main').innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Carta del restaurante</div><h1 class="page-title">La carta, clara y al día</h1><p class="page-subtitle">Los clientes ven exactamente lo que está disponible. Marca un producto como agotado sin editar toda la carta.</p></div><div class="head-actions"><button class="btn btn-primary" data-action="menu-item-new">＋ Nuevo producto</button><button class="btn" data-action="show-qr-general">▦ Abrir QR de carta</button></div></div>
      ${category ? `<div class="category-grid">${state.menu.map(cat => `<button type="button" class="category-tile ${cat === category ? 'is-active' : ''}" data-category="${esc(cat.id)}"><span class="category-icon">${esc(cat.icon || '🍴')}</span><span><span class="category-name">${esc(cat.name)}</span><span class="category-meta">${counted(cat.items.length, 'producto', 'productos')}</span></span></button>`).join('')}</div>
      <div class="panel"><div class="menu-section-head"><h2>${esc(category.name)}</h2><button type="button" class="btn btn-small" data-action="menu-category-edit" data-id="${esc(category.id)}">✎ Editar categoría</button></div>
        ${state.settings?.instantPaymentAll ? '<div class="inline-note">⚡ <span><strong>Pago inmediato activado para toda la carta</strong> (desde Control básico). Los interruptores de abajo no hacen falta mientras esté activo.</span></div>' : ''}
        ${category.items.map(item => `<div class="admin-menu-row"><div class="admin-menu-main"><strong>${esc(item.name)} <span style="font-weight:600;color:var(--muted)">· ${money(item.price)}</span></strong><span>${item.available === false ? 'Oculto temporalmente en la carta QR' : 'Visible para los clientes'}${item.instantPayment ? ' · ⚡ Pago inmediato' : ''}${mediaStatusLabel(item)}</span>${renderAllergenBadges(menuAllergenInfo(item.id))}</div><div class="row-actions"><button class="btn btn-small" data-action="menu-item-edit" data-menu-id="${esc(item.id)}">✎ Editar</button><button class="btn btn-small" data-action="menu-extras" data-menu-id="${esc(item.id)}">＋ Extras${(item.modifiers || []).length ? ` (${item.modifiers.length})` : ''}</button><button class="btn btn-small" data-action="media-edit" data-menu-id="${esc(item.id)}">🎬 Foto y vídeo</button><button class="btn btn-small" data-action="package-edit" data-menu-id="${esc(item.id)}">Configurar menú</button><button class="btn btn-small" data-action="recipe-edit" data-menu-id="${esc(item.id)}">${state.recipes?.some(r=>r.menuItemId===item.id)?'Editar receta':'Configurar receta'}</button><button class="stock-toggle ${item.instantPayment ? 'is-on' : ''}" data-menu-instant-toggle="${esc(item.id)}">${item.instantPayment ? '⚡ Pago inmediato: quitar' : 'Marcar pago inmediato'}</button><button class="stock-toggle ${item.available === false ? 'is-off' : ''}" data-menu-toggle="${esc(item.id)}">${item.available === false ? 'Volver a mostrar' : 'Marcar agotado'}</button></div></div>`).join('') || empty(`«${esc(category.name)}» está vacía`, 'Mientras no tenga productos, los clientes no la ven.')}
      </div>` : empty('La carta está vacía', 'Añade el primer producto: su categoría se crea con él.')}
    `;
  }

  function renderOwner() {
    const alerts = state.inventory.filter(item => item.expiry && daysUntil(item.expiry) <= 3).length;
    $('#main').innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Edición Owner</div><h1 class="page-title">Control sencillo del negocio</h1><p class="page-subtitle">Carta, inventario, caducidades y control de botellas.</p></div><div class="head-actions"><button class="btn btn-primary" data-view="inventory">Abrir inventario e Insights IA</button></div></div>
      <div class="summary-strip"><div class="summary-card"><div><span>Referencias de inventario</span><strong>${state.inventory.length}</strong></div><div class="summary-icon">▤</div></div><div class="summary-card"><div><span>Caducidad próxima</span><strong>${alerts}</strong></div><div class="summary-icon">◷</div></div><div class="summary-card"><div><span>Botellas controladas</span><strong>${state.inventory.filter(i=>i.kind==='bottle').length}</strong></div><div class="summary-icon">♜</div></div><div class="summary-card"><div><span>Insights</span><strong>IA opcional</strong></div><div class="summary-icon">✦</div></div></div>
      <div class="owner-layout">
      <section class="panel"><h2>⚡ Pago inmediato</h2><p class="panel-intro">Cuando un pedido es de pago inmediato, salta directo a "Listos para cobrar" sin pasar por cocina: pensado para barra, bebidas o un turno sin servicio de cocina.</p>
        <div class="summary-card"><div><span>Ajuste general</span><strong>${state.settings?.instantPaymentAll ? 'Activado para TODA la carta' : 'Desactivado'}</strong></div><div class="summary-icon">⚡</div></div>
        <div class="modal-actions"><button class="btn ${state.settings?.instantPaymentAll ? 'btn-primary' : ''}" data-settings-toggle="instantPaymentAll">${state.settings?.instantPaymentAll ? 'Desactivar para toda la carta' : 'Activar para toda la carta'}</button></div>
        <p class="panel-intro" style="margin-top:9px">También puedes marcarlo producto a producto (p. ej. solo bebidas o café) desde la pestaña <strong>Carta</strong>, sin tocar este ajuste general.</p>
      </section>
      <section class="panel"><h2>Disponibilidad de carta</h2><p class="panel-intro">La disponibilidad se refleja en la carta QR.</p>${state.menu.map(cat => `<div class="area-head" style="margin-top:13px"><div class="area-title">${esc(cat.name)}</div><span class="mod-label">${cat.items.length} productos</span></div>${cat.items.map(item => `<div class="admin-menu-row"><div class="admin-menu-main"><strong>${esc(item.name)}</strong><span>${money(item.price)}</span>${renderAllergenBadges(menuAllergenInfo(item.id))}</div><button class="stock-toggle ${item.available === false ? 'is-off' : ''}" data-menu-toggle="${esc(item.id)}">${item.available === false ? 'Agotado' : 'Disponible'}</button></div>`).join('')}`).join('')}</section>
      <section class="panel"><h2>Inventario inteligente</h2><p class="panel-intro">Escanea facturas, etiquetas o productos; confirma siempre los datos detectados antes de guardarlos.</p><div class="summary-card"><div><span>Artículos registrados</span><strong>${state.inventory.length}</strong></div></div><div class="modal-actions"><button class="btn btn-primary" data-view="inventory">Gestionar inventario</button></div><div class="inline-note">La IA recomienda y estima; nunca modifica cantidades ni decide compras por su cuenta.</div></section></div>`;
  }

  const HARDWARE_KEY = `kouzina:${shop}:hardware`;
  const HARDWARE_STATIONS = [
    { id:'bar', name:'Barra', purpose:'Bebidas y productos de barra' },
    { id:'kitchen', name:'Cocina', purpose:'Comandas de comida y modificaciones' },
    { id:'cash', name:'Caja', purpose:'Tickets y comprobantes' }
  ];
  // --- Servidor del local (Kouzina Local) ---------------------------------
  // Cuando la app se abre desde el ordenador del local (http://IP:9101), ese
  // ordenador es el servidor: guarda pedidos y cobros, imprime y abre el cajón
  // él mismo y sincroniza con la nube cuando hay internet. Nada de la
  // impresión pasa por internet.
  let hub = null, hubHardware = [];
  async function detectHub() {
    try {
      const response = await fetch('/api/hub/info', { cache:'no-store' });
      const info = response.ok ? await response.json() : null;
      hub = info?.hub ? info : null;
      if (hub) { const hw = await fetch('/api/hub/hardware', { cache:'no-store' }).then(r => r.json()); hubHardware = Array.isArray(hw.hardware) ? hw.hardware : []; }
    } catch (_) { /* sin servidor local: modo nube */ }
    updateHubPill();
    return hub;
  }
  // Avisos fijos en la cabecera, porque un mensaje que se va solo se pierde en pleno servicio:
  // sin conexión (en el teléfono no cabe el indicador) y lo que la impresora no ha sacado.
  let shownNotices = '';
  function renderNotices() {
    const failed = hub?.printer?.pendientes || [], notices = [];
    if (offline) notices.push(`<div class="top-notice is-phone"><span><strong>Sin conexión${hub ? ' con el ordenador del local' : ''}.</strong> Puedes seguir apuntando: se guarda en este teléfono y se envía al volver.</span></div>`);
    if (failed.length) notices.push(`<div class="top-notice"><span><strong>No salió por la impresora:</strong> ${esc(failed.slice(-4).map(f => f.what).join(', '))}${failed.length > 4 ? ` y ${failed.length - 4} más` : ''}. Mira que esté encendida, con papel y conectada.</span><button class="btn btn-small" data-action="print-again">🖶 Volver a imprimir</button><button class="btn btn-small" data-action="print-discard">Descartar</button></div>`);
    const html = customerMode ? '' : notices.join('');
    if (html === shownNotices) return;
    shownNotices = html;
    $('#topNotices').innerHTML = html;
    $('#topbar').classList.toggle('has-notices', Boolean(html));
  }
  async function answerPrinterNotice(discard) {
    if (!discard) toast('Imprimiendo…');
    try {
      const r = await fetch('/api/hub/print-again', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ descartar:discard }) });
      const j = await r.json();
      if (j.printer) hub.printer = j.printer;
      renderNotices();
      if (!r.ok) toast('La impresora sigue sin responder.', true);
      else if (discard) toast('Aviso descartado.');
    } catch (_) { toast('No hay conexión con el servidor del local.', true); }
  }
  function updateHubPill() {
    renderNotices();
    const pill = $('#connectionPill');
    if (!pill || !hub) return;
    pill.title = hub.cloud?.online ? 'Servidor del local conectado a la nube' : 'Servidor del local funcionando sin internet; se sincroniza al volver';
    pill.classList.toggle('is-offline', offline);
    pill.querySelector('span').textContent = offline ? 'Sin servidor local' : !hub.cloudUrl ? 'Servidor local' : hub.cloud?.online ? 'Servidor local · nube ✓' : 'Servidor local · sin internet';
  }
  async function refreshHubInfo() {
    if (!hub) return;
    try { const r = await fetch('/api/hub/info', { cache:'no-store' }); if (r.ok) { hub = await r.json(); updateHubPill(); } } catch (_) {}
  }
  function getHardwareConfig() {
    const defaults = HARDWARE_STATIONS.map(station => ({...station, enabled:false, brand:'', model:'', connection:'network', address:'', port:'9100', protocol:'escpos', codepage:'cp858', width:32, baud:9600, drawer:false}));
    try { const saved=hub ? hubHardware : JSON.parse(localStorage.getItem(HARDWARE_KEY)||'null'); return defaults.map(item=>({...item,...(Array.isArray(saved)?saved.find(x=>x.id===item.id):{})})); }
    catch (_) { return defaults; }
  }
  function saveHardwareConfig() {
    const config=HARDWARE_STATIONS.map(station=>{const p=`hw-${station.id}-`;return {...station,
      enabled:document.getElementById(p+'enabled')?.checked||false,
      brand:document.getElementById(p+'brand')?.value.trim()||'',
      model:document.getElementById(p+'model')?.value.trim()||'',
      connection:document.getElementById(p+'connection')?.value||'network',
      address:document.getElementById(p+'address')?.value.trim()||'',
      port:document.getElementById(p+'port')?.value.trim()||'9100',
      protocol:document.getElementById(p+'protocol')?.value||'escpos',
      codepage:document.getElementById(p+'codepage')?.value||'cp858',
      width:(v => v === 'a4' ? 'a4' : Number(v || 32))(document.getElementById(p+'width')?.value),
      baud:Number(document.getElementById(p+'baud')?.value||9600),
      drawer:document.getElementById(p+'drawer')?.checked||false,
      receiptOnPay:station.id==='cash' ? (document.getElementById('hw-cash-receipt')?.checked ?? true) : undefined,
      footerSale:station.id==='cash' ? (document.getElementById('hw-cash-footer-sale')?.value ?? getHardwareConfig().find(x=>x.id==='cash')?.footerSale) : undefined,
      footerAccount:station.id==='cash' ? (document.getElementById('hw-cash-footer-account')?.value ?? getHardwareConfig().find(x=>x.id==='cash')?.footerAccount) : undefined,
      logo:station.id==='cash' ? (pendingLogo === null ? null : pendingLogo || getHardwareConfig().find(x=>x.id==='cash')?.logo) : undefined};});
    pendingLogo = undefined;
    if (hub) { saveHubHardware(config).then(ok => { if (ok) { toast('Configuración guardada en el servidor del local'); renderHardware(); } }); return; }
    localStorage.setItem(HARDWARE_KEY,JSON.stringify(config));
    const previous=getDevicePrintSettings(), autoPrintKitchen=document.getElementById('dev-autoprint')?.checked||false;
    saveDevicePrintSettings({
      autoPrintKitchen,
      // Al activarla no se imprime el histórico: solo pedidos a partir de ahora.
      autoPrintSince: autoPrintKitchen && !previous.autoPrintKitchen ? Date.now() : previous.autoPrintSince,
      bridgeUrl:document.getElementById('dev-bridge-url')?.value.trim()||'http://127.0.0.1:9101',
      bridgeToken:document.getElementById('dev-bridge-token')?.value.trim()||''
    });
    toast('Configuración guardada en este terminal'); renderHardware();
  }
  async function saveHubHardware(config) {
    try {
      const r = await fetch('/api/hub/hardware', { method:'PUT', headers:{ 'content-type':'application/json' }, body:JSON.stringify(config) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `respuesta ${r.status}`);
      hubHardware = j.hardware || config; return true;
    } catch (error) { toast(`No se pudo guardar en el servidor del local: ${error.message}`, true); return false; }
  }
  function hubPanel() {
    const c = hub.cloud || {}, last = c.lastSyncAt ? new Date(c.lastSyncAt).toLocaleTimeString('es-ES') : 'nunca';
    const lan = (hub.lan || []).map(ip => `<code>http://${esc(ip)}:${esc(hub.port || 9101)}</code>`).join(' · ') || '<em>sin red local detectada</em>';
    return `<section class="panel"><div class="management-head"><div><h2>Servidor del local</h2><p class="panel-intro">Este ordenador guarda pedidos, cobros y facturas, imprime las comandas, abre el cajón y emite las facturas aunque no haya internet. Cuando vuelve la conexión, sincroniza solo con la nube y remite las facturas a la AEAT.</p></div><span class="dev-pill">v${esc(hub.version)}</span></div>
      <div class="inline-note"><span><strong>Tablets y móviles del equipo:</strong> conéctalos al wifi del local y abre ${lan}</span></div>
      <div class="inline-note"><span><strong>Nube:</strong> ${c.online ? `conectada (última sincronización ${esc(last)})` : esc(c.lastError ? `sin conexión: ${c.lastError}` : 'sin conexión')}${c.pulled ? ` · ${Number(c.pulled)} pedidos QR recibidos` : ''}</span></div>
      <div class="inline-note"><span><strong>AEAT:</strong> ${hub.aeat?.certificate ? 'certificado instalado' : 'sin certificado'} · ${Number(hub.aeat?.queue || 0)} facturas pendientes de remitir${hub.aeat?.lastError ? ` · ${esc(hub.aeat.lastError)}` : ''}</span></div>
      ${hub.printer?.lastError ? `<div class="inline-note"><span><strong>Última impresión fallida:</strong> ${esc(hub.printer.lastError)}</span></div>` : ''}
      <div class="modal-actions"><button class="btn btn-small" data-action="hub-sync">Sincronizar ahora</button><button class="btn btn-small" data-action="find-printers" data-kind="scan">🔎 Buscar impresoras de red</button><button class="btn btn-small" data-action="find-printers" data-kind="system">🖨 Impresoras de este ordenador (USB)</button><button class="btn btn-small" data-action="hub-config">Conexión con la nube y AEAT</button></div>
    </section>`;
  }
  // Primer arranque de un ejecutable a medida en un ordenador que ya tenía otro local:
  // sus datos no se mezclan solos si no está claro que son del mismo restaurante.
  function previousShopNote() {
    const old = hub?.anterior;
    if (!old || !['127.0.0.1', 'localhost'].includes(location.hostname)) return '';
    return `<div class="inline-note"><span><strong>Este ordenador tenía datos de «${esc(old.shop)}»:</strong> ${old.productos} productos, ${old.mesas} mesas, ${old.cobros} cobros y ${old.facturas} facturas. Si eran de ${esc(venueName())}, tráelos antes de empezar a trabajar. Si no, sigue sin ellos.</span><button class="btn btn-small" data-action="hub-import">Traer esos datos</button></div>`;
  }
  async function importPreviousShop() {
    try {
      const r = await fetch('/api/hub/import', { method:'POST' }), j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `respuesta ${r.status}`);
      hub.anterior = null; closeModal(); await loadRemoteState(); toast('Datos recuperados.');
    } catch (error) { toast(`No se pudieron traer: ${error.message}`, true); }
  }
  async function openHubConfig() {
    let cfg;
    try { const r = await fetch('/api/hub/config'); cfg = await r.json(); if (!r.ok) throw new Error(cfg.error || `respuesta ${r.status}`); }
    catch (error) { toast(error.message, true); return; }
    showModal(`<div class="modal-head"><div><h2>Conexión con la nube y AEAT</h2><p>Solo se puede cambiar desde el ordenador donde está instalado el servidor. Tras guardar, reinicia el servidor (o el ordenador).</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="form-field"><label for="hub-shop">Identificador del local</label><input id="hub-shop" value="${esc(cfg.shop)}"></div>
      <div class="form-field"><label for="hub-cloud">Dirección de Kouzina en la nube</label><input id="hub-cloud" value="${esc(cfg.cloudUrl)}" placeholder="https://kouzina-hub-mvp.….workers.dev"></div>
      <div class="form-field"><label for="hub-secret">Clave de sincronización ${cfg.hubSecretSet ? '(ya configurada; déjala vacía para mantenerla)' : ''}</label><input id="hub-secret" type="password" autocomplete="off"></div>
      <div class="form-field"><label for="hub-producer-nif">NIF del fabricante del software</label><input id="hub-producer-nif" value="${esc(cfg.producer?.nif || '')}"></div>
      <div class="form-field"><label for="hub-producer-name">Razón social del fabricante</label><input id="hub-producer-name" value="${esc(cfg.producer?.name || '')}"></div>
      <div class="form-field"><label for="hub-pfx">Ruta del certificado (.p12/.pfx) en este ordenador</label><input id="hub-pfx" value="${esc(cfg.aeat?.pfxPath || '')}" placeholder="C:\\Kouzina\\certificado.p12"></div>
      <div class="form-field"><label for="hub-pass">Contraseña del certificado</label><input id="hub-pass" type="password" autocomplete="off" placeholder="Déjala vacía para mantenerla"></div>
      <label class="mod-label"><input id="hub-sello" type="checkbox" ${cfg.aeat?.certType === 'sello' ? 'checked' : ''}> Es un certificado de sello</label>
      <div class="modal-actions"><button class="btn btn-primary" data-action="hub-config-save">Guardar</button></div>`);
  }
  async function saveHubConfig() {
    const v = id => document.getElementById(id)?.value.trim() || '';
    const patch = { shop:v('hub-shop'), cloudUrl:v('hub-cloud'), producer:{ nif:v('hub-producer-nif'), name:v('hub-producer-name') }, aeat:{ pfxPath:v('hub-pfx'), certType:document.getElementById('hub-sello')?.checked ? 'sello' : '' } };
    if (v('hub-secret')) patch.hubSecret = v('hub-secret');
    if (document.getElementById('hub-pass')?.value) patch.aeat.passphrase = document.getElementById('hub-pass').value;
    try {
      const r = await fetch('/api/hub/config', { method:'PUT', headers:{ 'content-type':'application/json' }, body:JSON.stringify(patch) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `respuesta ${r.status}`);
      closeModal(); toast('Guardado. Reinicia el servidor del local para aplicarlo.');
    } catch (error) { toast(`No se pudo guardar: ${error.message}`, true); }
  }
  function renderHardware() {
    const config=getHardwareConfig(), device=getDevicePrintSettings(), hwCash=config.find(item=>item.id==='cash');
    $('#main').innerHTML=`
      <div class="page-head"><div><div class="page-kicker">Edición Owner · Dispositivos</div><h1 class="page-title">Hardware e impresoras</h1><p class="page-subtitle">Configura las estaciones de barra, cocina y caja. Admite distintas marcas y tipos de conexión.</p></div><div class="head-actions"><button class="btn btn-primary" data-action="save-hardware">Guardar configuración</button></div></div>
      ${hub ? `<div class="inline-note"><span>Estás en el <strong>servidor del local</strong>: la configuración se guarda en este ordenador y vale para todas las tablets. Las impresoras pueden ser <strong>de red</strong> (Ethernet/Wi-Fi) o <strong>USB instaladas en este ordenador</strong>. Imprimir y abrir el cajón no necesita internet.</span></div>` : ''}${hub ? hubPanel() : `<div class="inline-note"><span>La configuración se guarda en este navegador. <strong>USB y Serie por cable</strong> imprimen directamente desde Chrome o Edge de escritorio. <strong>Red (Ethernet/Wi-Fi)</strong> imprime a través de Kouzina Print Bridge, que se instala una vez en un ordenador del local. Bluetooth todavía no está soportado.</span></div>`}
      <div class="management-grid hardware-grid">${config.map(item=>{
        const cableReady = item.enabled && item.protocol==='escpos' && ['usb','serial','network','system','browser'].includes(item.connection);
        return `<section class="panel"><div class="management-head"><div><h2>${esc(item.name)}</h2><p class="panel-intro">${esc(item.purpose)}</p></div><label class="mod-label"><input id="hw-${item.id}-enabled" type="checkbox" ${item.enabled?'checked':''}> Activa</label></div>
          <div class="form-field"><label for="hw-${item.id}-brand">Fabricante</label><input id="hw-${item.id}-brand" value="${esc(item.brand)}" placeholder="Premier, Epson, Star, Bixolon…"></div>
          <div class="form-field"><label for="hw-${item.id}-model">Modelo</label><input id="hw-${item.id}-model" value="${esc(item.model)}" placeholder="Modelo de impresora"></div>
          <div class="form-field"><label for="hw-${item.id}-connection">Conexión</label><select id="hw-${item.id}-connection">${hub ? `<option value="network" ${item.connection==='network'?'selected':''}>Ethernet / Wi-Fi (red)</option><option value="system" ${item.connection==='system'?'selected':''}>USB instalada en el ordenador del local (con su driver)</option><option value="browser" ${item.connection==='browser'?'selected':''}>Diálogo de imprimir (cualquier impresora: A4, portátil…)</option>` : `<option value="network" ${item.connection==='network'?'selected':''}>Ethernet / Wi-Fi (red, vía Print Bridge)</option><option value="usb" ${item.connection==='usb'?'selected':''}>USB por cable (directo, Web Serial)</option><option value="system" ${item.connection==='system'?'selected':''}>USB con driver de Windows/Mac (vía Print Bridge)</option><option value="browser" ${item.connection==='browser'?'selected':''}>Diálogo de imprimir (cualquier impresora: A4, portátil…)</option><option value="bluetooth" ${item.connection==='bluetooth'?'selected':''}>Bluetooth (no soportado aún)</option><option value="serial" ${item.connection==='serial'?'selected':''}>Serie por cable (directo, Web Serial)</option>`}</select></div>
${item.connection==='browser'?'':`          <div class="form-field"><label for="hw-${item.id}-address">${item.connection==='system'?'Nombre de la impresora en el ordenador':'IP / identificador local'}</label><input id="hw-${item.id}-address" value="${esc(item.address)}" placeholder="Ej. 192.168.1.120"></div>
          <div class="form-field"><label for="hw-${item.id}-port">Puerto de red</label><input id="hw-${item.id}-port" value="${esc(item.port)}" inputmode="numeric" placeholder="9100"></div>`}
          <div class="form-field"><label for="hw-${item.id}-protocol">Protocolo</label><select id="hw-${item.id}-protocol"><option value="escpos" ${item.protocol==='escpos'?'selected':''}>ESC/POS</option><option value="windows" ${item.protocol==='windows'?'selected':''}>Driver / cola del sistema</option><option value="vendor" ${item.protocol==='vendor'?'selected':''}>SDK / protocolo del fabricante</option></select></div>
          <div class="form-field"><label for="hw-${item.id}-codepage">Caracteres (tildes, ñ, €)</label><select id="hw-${item.id}-codepage"><option value="cp858" ${item.codepage==='cp858'?'selected':''}>CP858 · Epson y mayoría de clones</option><option value="wpc1252" ${item.codepage==='wpc1252'?'selected':''}>WPC1252 · Windows Latin</option><option value="gbk" ${item.codepage==='gbk'?'selected':''}>Impresora china (si con CP858 salen huecos o letras chinas)</option><option value="ascii" ${item.codepage==='ascii'?'selected':''}>Sin tildes (compatibilidad máxima)</option></select></div>
          <div class="form-field"><label for="hw-${item.id}-width">Ancho de papel</label><select id="hw-${item.id}-width"><option value="32" ${Number(item.width)===32?'selected':''}>58 mm (32 caracteres)</option><option value="42" ${Number(item.width)===42?'selected':''}>80 mm (42 caracteres)</option><option value="48" ${Number(item.width)===48?'selected':''}>80 mm (48 caracteres)</option><option value="a4" ${item.width==='a4'?'selected':''}>Hoja A4 (impresora normal)</option></select></div>
          ${['usb','serial'].includes(item.connection)?`<div class="form-field"><label for="hw-${item.id}-baud">Velocidad (baudios)</label><select id="hw-${item.id}-baud">${[9600,19200,38400,115200].map(b=>`<option value="${b}" ${Number(item.baud)===b?'selected':''}>${b}</option>`).join('')}</select></div>`:''}
          ${item.id==='cash'?`<label class="mod-label" style="margin-top:8px"><input id="hw-cash-drawer" type="checkbox" ${item.drawer?'checked':''}> Cajón portamonedas conectado a esta impresora (puerto DK)</label>
          <label class="mod-label"><input id="hw-cash-receipt" type="checkbox" ${item.receiptOnPay!==false?'checked':''}> Imprimir el tique al cobrar</label>
          <div class="form-field"><label for="hw-cash-footer-sale">Pie del tique al cobrar <span class="management-footnote">(una línea por renglón; vacío = sin pie)</span></label><textarea id="hw-cash-footer-sale" rows="2" maxlength="500">${esc(item.footerSale ?? window.KouzinaEscpos.DEFAULT_SALE_FOOTER)}</textarea></div>
          <div class="form-field"><label for="hw-cash-footer-account">Pie de la cuenta provisional <span class="management-footnote">(vacío = sin pie)</span></label><textarea id="hw-cash-footer-account" rows="2" maxlength="500">${esc(item.footerAccount ?? window.KouzinaEscpos.DEFAULT_ACCOUNT_FOOTER)}</textarea></div>
          <div class="form-field"><label>Logo del tique</label><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${item.logo?`<canvas data-logo-preview width="${item.logo.width}" height="${item.logo.height}" style="max-width:160px;background:#fff;border:1px solid #ddd"></canvas>`:'<span class="management-footnote">Sin logo</span>'}<button class="btn btn-small" data-action="logo-pick">Elegir imagen…</button>${item.logo?'<button class="btn btn-small" data-action="logo-clear">Quitar</button>':''}</div></div>`:''}
          ${item.connection==='browser'?`<div class="inline-note"><span><strong>Plan B:</strong> el tique se abre en el diálogo de imprimir de este dispositivo y eliges la impresora. Funciona con cualquier impresora instalada, pero no abre el cajón ni corta el papel. En Chrome, si lo arrancas con <code>--kiosk-printing</code>, imprime sin preguntar.</span></div>`:''}
          <div class="inline-note">Estado: <strong>${item.enabled?'Configurada (sin verificar conexión)':'Desactivada'}</strong></div>
          ${cableReady ? `<div class="modal-actions"><button class="btn btn-small" data-action="print-test" data-station="${esc(item.id)}">🖶 Probar impresión</button>${item.id==='cash'&&item.drawer?'<button class="btn btn-small" data-action="drawer-test">Probar cajón</button>':''}</div>` : ''}
        </section>`;}).join('')}</div>
      <section class="panel"><div class="management-head"><div><h2>Cajón portamonedas</h2><p class="panel-intro">Se conecta al puerto DK (RJ11/RJ12) de la impresora de Caja. Kouzina lo abre automáticamente solo al confirmar un cobro en efectivo; no hay botón de apertura libre fuera de esta pantalla de pruebas.</p></div><span class="dev-pill">${hwCash?.drawer?'Conectado a Caja':'Sin configurar'}</span></div><p class="management-footnote">Marca "Cajón portamonedas conectado" en la estación Caja y guarda. La Caja debe ser una impresora ESC/POS (USB, serie o red).</p></section>
      ${hub ? '' : `<section class="panel"><div class="management-head"><div><h2>Este dispositivo</h2><p class="panel-intro">Ajustes que solo afectan a este navegador.</p></div></div>
        <label class="mod-label"><input id="dev-autoprint" type="checkbox" ${device.autoPrintKitchen?'checked':''}> Imprimir automáticamente las comandas de cocina desde este dispositivo</label>
        <p class="management-footnote">Actívalo en un solo dispositivo del local (el que está junto a la impresora de cocina o tiene el Print Bridge). Se imprimen los pedidos QR al entrar y los del equipo al pulsar "Enviar a cocina". Los de pago inmediato no se imprimen. Debe quedarse esta pantalla abierta.</p>
      </section>
      <section class="panel"><div class="management-head"><div><h2>Kouzina Print Bridge</h2><p class="panel-intro">Servicio local para impresoras de red (Ethernet/Wi-Fi, puerto 9100). Imprime en impresoras de red y en impresoras USB instaladas en el ordenador (Windows o Mac). En Windows se instala con doble clic en <code>INSTALAR.cmd</code> y arranca solo al encender; el instalador muestra el código de vinculación.</p></div><span class="dev-pill">Red</span></div>
        <div class="form-field"><label for="dev-bridge-url">Dirección del Print Bridge</label><input id="dev-bridge-url" value="${esc(device.bridgeUrl)}" placeholder="http://127.0.0.1:9101"></div>
        <div class="form-field"><label for="dev-bridge-token">Código de vinculación</label><input id="dev-bridge-token" value="${esc(device.bridgeToken)}" placeholder="Lo muestra el Print Bridge al arrancar" autocomplete="off"></div>
        <div class="modal-actions"><button class="btn btn-small" data-action="bridge-test">Comprobar conexión</button><button class="btn btn-small" data-action="find-printers" data-kind="scan">🔎 Buscar impresoras de red</button><button class="btn btn-small" data-action="find-printers" data-kind="system">🖨 Impresoras de este ordenador (USB)</button></div>
        <div class="inline-note">Usa Chrome o Edge. Safari no permite que una web hable con servicios locales.</div>
      </section>`}`;
    const logo = pendingLogo || (pendingLogo === null ? null : hwCash?.logo);
    document.querySelectorAll('[data-logo-preview]').forEach(canvas => drawLogo(canvas, logo));
  }
  // Logo del tique: la imagen se pasa a blanco y negro (1 bit por punto, con
  // tramado) al ancho de un tique de 80 mm, y se guarda con la configuración
  // para que el servidor del local lo imprima sin internet.
  let pendingLogo; // undefined: sin cambios · null: quitar · objeto: nuevo
  // Selector de archivos fuera de la pantalla que se repinta: si la app se
  // redibuja (p. ej. al reconectar) mientras está abierto, la imagen no se pierde.
  function pickFile(accept) {
    document.querySelectorAll('input[data-file-picker]').forEach(el => el.remove());
    return new Promise(resolve => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = accept; input.hidden = true; input.dataset.filePicker = '';
      document.body.appendChild(input);
      for (const type of ['change', 'cancel']) input.addEventListener(type, () => { resolve(input.files?.[0] || null); input.remove(); }, { once:true });
      input.click();
    });
  }
  async function imageToLogo(file) {
    const img = await createImageBitmap(file);
    // Cabe en 384 × 320 puntos sin deformarse; el ancho va de 8 en 8.
    const width = Math.max(8, Math.floor(img.width * Math.min(1, 384 / img.width, 320 / img.height) / 8) * 8);
    const height = Math.max(1, Math.round(img.height * width / img.width));
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); ctx.drawImage(img, 0, 0, width, height);
    const px = ctx.getImageData(0, 0, width, height).data;
    const lum = new Float32Array(width * height);
    // Más contraste: los fondos claros quedan blancos y los trazos oscuros, negros.
    for (let i = 0; i < lum.length; i++) { const v = 0.299 * px[i*4] + 0.587 * px[i*4+1] + 0.114 * px[i*4+2]; lum[i] = v > 185 ? 255 : v < 70 ? 0 : (v - 70) * 255 / 115; }
    const bpr = width / 8, bits = new Uint8Array(bpr * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x, old = lum[i], black = old < 128, err = old - (black ? 0 : 255);
      if (black) bits[y * bpr + (x >> 3)] |= 0x80 >> (x & 7);
      if (x + 1 < width) lum[i + 1] += err * 7 / 16;
      if (y + 1 < height) { if (x > 0) lum[i + width - 1] += err * 3 / 16; lum[i + width] += err * 5 / 16; if (x + 1 < width) lum[i + width + 1] += err / 16; }
    }
    let bin = ''; for (const b of bits) bin += String.fromCharCode(b);
    return { width, height, data:btoa(bin) };
  }
  function drawLogo(canvas, logo) {
    if (!logo) return;
    canvas.width = logo.width; canvas.height = logo.height;
    const ctx = canvas.getContext('2d'), out = ctx.createImageData(logo.width, logo.height);
    const raw = atob(logo.data), bpr = logo.width / 8;
    for (let y = 0; y < logo.height; y++) for (let x = 0; x < logo.width; x++) {
      const v = raw.charCodeAt(y * bpr + (x >> 3)) & (0x80 >> (x & 7)) ? 0 : 255, i = (y * logo.width + x) * 4;
      out.data[i] = out.data[i+1] = out.data[i+2] = v; out.data[i+3] = 255;
    }
    ctx.putImageData(out, 0, 0);
  }
  function logoDataUrl(logo) { const c = document.createElement('canvas'); drawLogo(c, logo); return c.toDataURL('image/png'); }

  // --- Impresión ESC/POS: cable (Web Serial) y red (Kouzina Print Bridge) ---
  // Muchas impresoras de tique "por cable" (Premier/Rongta/Epson-compatibles)
  // se presentan como puerto serie, así que Web Serial basta para imprimir sin
  // instalar nada. Las impresoras de red (Ethernet/Wi-Fi, puerto 9100) reciben
  // el trabajo a través de Kouzina Print Bridge, un pequeño servicio local
  // (carpeta bridge/ del repositorio) porque el navegador no puede abrir
  // sockets TCP directos.
  const SERIAL_PORT_KEY = stationId => `kouzina:${shop}:serialport:${stationId}`;
  const DEVICE_PRINT_KEY = `kouzina:${shop}:device-print`;
  const PRINTED_KEY = `kouzina:${shop}:printed-orders`;

  function getDevicePrintSettings() {
    const defaults = { autoPrintKitchen:false, autoPrintSince:0, bridgeUrl:'http://127.0.0.1:9101', bridgeToken:'' };
    try { return { ...defaults, ...(JSON.parse(localStorage.getItem(DEVICE_PRINT_KEY) || 'null') || {}) }; }
    catch (_) { return defaults; }
  }
  function saveDevicePrintSettings(patch) {
    const next = { ...getDevicePrintSettings(), ...patch };
    localStorage.setItem(DEVICE_PRINT_KEY, JSON.stringify(next));
    return next;
  }

  const { encodeText, buildTicketBytes, qrBytes, drawerKickBytes, orderNeedsKitchenTicket, saleReceipt, tableLines, vatLines } = window.KouzinaEscpos;
  const receiptContext = () => ({ fiscal:state.fiscal || {}, menu:state.menu, tables:state.tables, footerText:getHardwareConfig().find(item => item.id === 'cash')?.footerSale });
  const kitchenTicketBytes = order => window.KouzinaEscpos.kitchenTicketBytes(order, { tables:state.tables });
  const invoiceTicket = invoice => saleReceipt({ ...receiptContext(), invoice });
  // Cuenta provisional (antes de cobrar): mismo diseño que el tique de caja.
  const accountReceiptBytes = (tableId, orders, total, discountPercent = 0) => {
    const items = orders.flatMap(o => (o.items || []).map(i => ({ itemId:i.itemId, name:i.name, qty:i.qty, lineTotal:i.lineTotal })));
    const ticket = saleReceipt({ ...receiptContext(), sale:{ tableId, items, total, discountPercent, paidAt:Date.now(), method:'pendiente' } });
    ticket.preLines = ticket.preLines.filter(l => !/^Pago:/.test(l)); ticket.preLines[0] = 'Cuenta provisional';
    ticket.footer = window.KouzinaEscpos.footerLines(getHardwareConfig().find(item => item.id === 'cash')?.footerAccount, window.KouzinaEscpos.DEFAULT_ACCOUNT_FOOTER);
    return ticket;
  };
  // Tras un cobro completo sin factura: tique de caja, si la Caja lo tiene activado.
  function printSaleReceipt(action, invoices) {
    if (!['order.pay', 'table.account.close'].includes(action?.type) || invoices?.length) return;
    const hw = getHardwareConfig();
    const cash = hw.find(item => item.id === 'cash');
    if (hub && cash?.connection !== 'browser') return; // lo imprime el servidor del local
    if (cash?.receiptOnPay === false || !hw.some(item => item.enabled)) return;
    const sale = state.paid?.[0];
    if (sale && !sale.partial) sendToStation('cash', saleReceipt({ ...receiptContext(), sale }), { interactive:false, silent:true });
  }

  async function getSerialPort(stationId) {
    if (!('serial' in navigator)) return null;
    try {
      const remembered = JSON.parse(localStorage.getItem(SERIAL_PORT_KEY(stationId)) || 'null');
      if (remembered) {
        const known = await navigator.serial.getPorts();
        const match = known.find(port => { const info = port.getInfo(); return info.usbVendorId === remembered.vendorId && info.usbProductId === remembered.productId; });
        if (match) return match;
      }
    } catch (_) {}
    const port = await navigator.serial.requestPort();
    try { const info = port.getInfo(); localStorage.setItem(SERIAL_PORT_KEY(stationId), JSON.stringify({ vendorId:info.usbVendorId, productId:info.usbProductId })); } catch (_) {}
    return port;
  }
  async function writeSerial(config, bytes, { interactive }) {
    if (!('serial' in navigator)) throw new Error('este navegador no soporta impresión por cable (usa Chrome o Edge de escritorio en el ordenador conectado a la impresora)');
    let port;
    if (interactive) port = await getSerialPort(config.id);
    else {
      // Sin gesto del usuario no se puede pedir permiso: solo puertos ya autorizados.
      const remembered = JSON.parse(localStorage.getItem(SERIAL_PORT_KEY(config.id)) || 'null');
      const known = await navigator.serial.getPorts();
      port = known.find(p => { const info = p.getInfo(); return remembered && info.usbVendorId === remembered.vendorId && info.usbProductId === remembered.productId; });
      if (!port) throw new Error(`la impresora de ${config.name} aún no está autorizada en este navegador; pulsa "Probar impresión" una vez`);
    }
    if (!port.readable && !port.writable) await port.open({ baudRate:Number(config.baud) || 9600 });
    const writer = port.writable.getWriter();
    try { await writer.write(bytes); } finally { writer.releaseLock(); }
  }
  function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }
  async function writeBridge(config, bytes) {
    const device = getDevicePrintSettings();
    const system = config.connection === 'system';
    if (!config.address) throw new Error(system ? `elige la impresora del ordenador para ${config.name}` : `falta la IP de la impresora de ${config.name}`);
    if (!device.bridgeToken) throw new Error('falta el código de vinculación del Print Bridge (Hardware e impresoras)');
    let response;
    try {
      response = await fetch(`${device.bridgeUrl.replace(/\/$/, '')}/print`, {
        method:'POST',
        headers:{ 'content-type':'application/json', 'x-kouzina-token':device.bridgeToken },
        body:JSON.stringify(system ? { printer:config.address, data:bytesToBase64(bytes), station:config.id } : { host:config.address, port:Number(config.port) || 9100, data:bytesToBase64(bytes), station:config.id })
      });
    } catch (_) {
      throw new Error('no se encuentra Kouzina Print Bridge en este ordenador (¿está arrancado?)');
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Print Bridge respondió ${response.status}`);
  }
  async function bridgeGet(pathname) {
    if (hub) {
      const r = await fetch(pathname === '/scan' ? '/api/hub/scan' : '/api/hub/printers', { cache:'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `servidor del local respondió ${r.status}`);
      return j;
    }
    const device = { ...getDevicePrintSettings(), bridgeUrl:$('#dev-bridge-url')?.value.trim() || getDevicePrintSettings().bridgeUrl, bridgeToken:$('#dev-bridge-token')?.value.trim() || getDevicePrintSettings().bridgeToken };
    if (!device.bridgeToken) throw new Error('pon primero el código de vinculación del Print Bridge');
    let response;
    try { response = await fetch(`${device.bridgeUrl.replace(/\/$/, '')}${pathname}`, { headers:{ 'x-kouzina-token':device.bridgeToken } }); }
    catch (_) { throw new Error('no se encuentra Kouzina Print Bridge en este ordenador (¿está instalado y arrancado?)'); }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Print Bridge respondió ${response.status}`);
    return result;
  }
  // Asigna una impresora encontrada a una estación y guarda.
  function assignPrinter(stationId, patch) {
    const config = getHardwareConfig().map(item => item.id === stationId ? { ...item, ...patch, enabled:true, protocol:'escpos' } : item);
    if (hub) { closeModal(); saveHubHardware(config).then(ok => { if (ok) { renderHardware(); toast(`Impresora asignada a ${HARDWARE_STATIONS.find(s => s.id === stationId)?.name}. Pulsa "Probar impresión".`); } }); return; }
    localStorage.setItem(HARDWARE_KEY, JSON.stringify(config));
    closeModal(); renderHardware();
    toast(`Impresora asignada a ${HARDWARE_STATIONS.find(s => s.id === stationId)?.name}. Pulsa "Probar impresión".`);
  }
  async function openPrinterFinder(kind) {
    showModal(`<div class="modal-head"><div><h2>${kind === 'scan' ? 'Buscando impresoras de red…' : 'Impresoras de este ordenador'}</h2><p>${kind === 'scan' ? 'Puede tardar unos segundos.' : 'Leyendo las impresoras instaladas…'}</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="loader"></div>`);
    try {
      const { printers = [] } = await bridgeGet(kind === 'scan' ? '/scan' : '/printers');
      const stations = HARDWARE_STATIONS.map(st => st);
      const rows = printers.map((p, i) => {
        const label = kind === 'scan' ? `${p.host}:${p.port}` : p.name;
        const detail = kind === 'scan' ? 'Impresora de red (puerto 9100 abierto)' : [p.driver, p.port].filter(Boolean).join(' · ');
        return `<div class="admin-menu-row"><div class="admin-menu-main"><strong>${esc(label)}</strong><span>${esc(detail)}</span></div><div class="modal-actions">${stations.map(st => `<button class="btn btn-small" data-action="assign-printer" data-kind="${kind}" data-index="${i}" data-station="${st.id}">${esc(st.name)}</button>`).join('')}</div></div>`;
      }).join('');
      window.__kzFound = printers;
      showModal(`<div class="modal-head"><div><h2>${kind === 'scan' ? 'Impresoras de red encontradas' : 'Impresoras de este ordenador'}</h2><p>Elige a qué estación asignar cada una.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
        ${rows || `<p class="panel-intro">${kind === 'scan' ? 'No se encontró ninguna impresora en la red del router. Muchas impresoras traen una IP de fábrica de otra red: imprime su hoja de prueba (mantén pulsado FEED al encenderla), escribe a mano la IP que aparece y guarda. Kouzina conectará este ordenador a esa red (en Windows y Linux; puede pedir permiso una vez).' : 'No hay impresoras instaladas. Instala el driver del fabricante (o "Generic / Text Only") y vuelve a buscar.'}</p>`}`);
    } catch (error) {
      showModal(`<div class="modal-head"><div><h2>No se pudo buscar</h2><p>${esc(error.message)}</p></div><button class="icon-close" data-action="close-modal">×</button></div>`);
    }
  }
  // Plan B: cualquier impresora instalada (A4, portátil…) a través del diálogo de
  // imprimir del navegador. El tique se maqueta como una página: 58 mm, 80 mm o A4.
  function ticketHtml(ticket, width, logo) {
    const a4 = width === 'a4';
    const paper = a4 ? 'A4' : Number(width) === 32 ? '58mm' : '80mm';
    const cols = a4 ? 48 : Number(width) || 32;
    const lines = list => [].concat(list || []).filter(x => x !== '' && x != null).map(x => `<div>${esc(x)}</div>`).join('');
    const qr = ticket.qr ? `<div class="c qr"><div>QR tributario:</div><img src="${window.KouzinaQr.src(ticket.qr)}" alt="${esc(ticket.qr)}"></div>` : '';
    const money = window.KouzinaEscpos.money;
    const table = (ticket.table ? (rows => `<div class="b">${esc(rows[0])}</div>${lines(rows.slice(1))}`)(tableLines(ticket.table, cols)) : '')
      + window.KouzinaEscpos.rowLines(ticket.rows, cols).map(([row, bold]) => (/^-+$/.test(row) ? '<div class="hr"></div>' : `<div${bold ? ' class="b"' : ''}>${esc(row)}</div>`)).join('');
    const vat = ticket.vat?.length ? `${lines(vatLines(ticket.vat, cols))}<div class="hr"></div>` : '';
    return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${esc(ticket.header || 'Tique')}</title><style>
      @page{size:${a4 ? 'A4' : `${paper} auto`};margin:${a4 ? '15mm' : '3mm'}}
      body{font:${a4 ? '12pt' : '7pt'}/1.35 ui-monospace,Menlo,Consolas,monospace;color:#000;margin:0;${a4 ? 'max-width:120mm' : ''}}
      .c{text-align:center}div{white-space:pre-wrap}.b{font-weight:700}.h{font-weight:700;font-size:1.25em}.hr{border-top:1px dashed #000;margin:6px 0}.t{font-weight:700;font-size:1.15em;margin-top:4px}
      .big{font-size:1.9em;font-weight:700;text-align:right}.title{font-size:2.6em;font-weight:700;text-decoration:underline}.note{font-size:1.8em;font-weight:700;text-decoration:underline}.bl div{font-size:1.6em;margin:6px 0}
      .logo{display:block;margin:0 auto 6px;max-width:60%}.qr img{width:36mm;height:36mm;margin:0 auto;display:block}.pre{margin:6px 0 4px}
    </style></head><body>
      ${ticket.logo && logo ? `<img class="logo" src="${logoDataUrl(logo)}" alt="">` : ''}
      <div class="c h">${esc(ticket.header || '')}</div><div class="c">${lines(ticket.subheader)}</div>
      ${ticket.title ? `<div class="c title">${esc(ticket.title)}</div>` : ''}${ticket.note ? `<div class="c note">${esc(ticket.note)}</div>` : ''}
      ${ticket.bigLines ? `<div class="bl">${lines(ticket.lines)}</div></body></html>` : `
      <div class="pre">${lines(ticket.preLines)}</div><div class="hr"></div>${table}${lines(ticket.lines)}<div class="hr"></div>${vat}
      ${ticket.total != null ? (ticket.bigTotal ? `<div class="big">Total: ${esc(money(ticket.total))}</div>` : `<div class="t">TOTAL: ${esc(money(ticket.total))}</div>`) : ''}${qr}<div class="c">${lines(ticket.footer)}</div>
    </body></html>`}`;
  }
  function printInBrowser(ticket, config) {
    return new Promise(resolve => {
      const frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
      document.body.appendChild(frame);
      const doc = frame.contentDocument;
      doc.open(); doc.write(ticketHtml(ticket, config.width, config.logo || getHardwareConfig().find(item => item.logo)?.logo)); doc.close();
      const done = ok => { setTimeout(() => frame.remove(), 1000); resolve(ok); };
      const go = () => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); done(true); }
        catch (_) { toast('No se pudo abrir el diálogo de imprimir.', true); done(false); }
      };
      // El logo y el QR van dentro del tique, pero tardan un instante en dibujarse.
      const drawn = Promise.all([...doc.images].map(img => img.decode().catch(() => {})));
      Promise.race([drawn, new Promise(r => setTimeout(r, 3000))]).then(() => setTimeout(go, 50));
    });
  }

  // Una cola por estación: dos tiques seguidos nunca se mezclan en el puerto.
  const stationQueues = new Map();
  function sendToStation(stationId, payload, { interactive = true, silent = false } = {}) {
    const previous = stationQueues.get(stationId) || Promise.resolve();
    const job = previous.catch(() => {}).then(() => sendNow(stationId, payload, { interactive, silent }));
    stationQueues.set(stationId, job);
    return job;
  }
  async function sendNow(stationId, payload, { interactive, silent }) {
    // Con una sola impresora configurada, se usa para todo (comandas, cuentas, facturas).
    const hw = getHardwareConfig();
    const config = [hw.find(item => item.id === stationId), ...['cash', 'kitchen', 'bar'].map(id => hw.find(item => item.id === id))].find(item => item?.enabled) || hw.find(item => item.id === stationId);
    if (config?.enabled && config.connection === 'browser') {
      // El cajón necesita una impresora de tiques: con el diálogo de imprimir no se puede abrir.
      if (payload instanceof Uint8Array) return false;
      return printInBrowser(payload, config);
    }
    if (hub) return sendViaHub(stationId, payload, { silent });
    const fail = message => { if (!silent || interactive) toast(`No se pudo imprimir: ${message}.`, true); return false; };
    if (!config || !config.enabled) return fail(`activa y configura la estación "${stationId}" en Hardware e impresoras`);
    if (config.protocol !== 'escpos') return fail('esta estación no usa ESC/POS; solo se admite impresión ESC/POS directa');
    const logo = config.logo || getHardwareConfig().find(item => item.logo)?.logo;
    const bytes = payload instanceof Uint8Array ? payload : buildTicketBytes(payload, { codepage:config.codepage, width:config.width, logo });
    try {
      if (['usb','serial'].includes(config.connection)) await writeSerial(config, bytes, { interactive });
      else if (['network','system'].includes(config.connection)) await writeBridge(config, bytes);
      else return fail('Bluetooth todavía no está soportado; usa USB o red');
      if (!silent) toast('Ticket enviado a la impresora.');
      return true;
    } catch (error) {
      return fail(error?.message || 'no se pudo conectar con la impresora');
    }
  }
  // La impresora conserva su IP de fábrica en otra red: el servidor del local
  // se une a esa red (Windows pide permiso una vez en ese ordenador) y se reintenta.
  const onServerPc = () => /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
  async function joinPrinterNetwork(stationId) {
    toast('La impresora está en otra red. Conectando este ordenador a su red: si pide permiso o contraseña, acéptalo.');
    const r = await fetch('/api/hub/join-network', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ station:stationId }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.error || 'no se pudo conectar con la red de la impresora');
  }
  async function sendViaHub(stationId, payload, { silent = false, drawer = false, joined = false } = {}) {
    const body = drawer ? { station:stationId, drawer:true } : payload instanceof Uint8Array ? { station:stationId, data:bytesToBase64(payload) } : { station:stationId, ticket:payload };
    try {
      const r = await fetch('/api/print', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (j.offSubnet && !joined) {
        if (!onServerPc()) throw new Error(`${j.error}. Abre Kouzina en el ordenador del servidor (http://127.0.0.1:9101) y pulsa «Probar impresión» allí para conectarlo`);
        await joinPrinterNetwork(stationId);
        return sendViaHub(stationId, payload, { silent, drawer, joined:true });
      }
      if (!r.ok || !j.ok) throw new Error(j.error || `servidor del local respondió ${r.status}`);
      if (!silent) toast('Ticket enviado a la impresora.');
      return true;
    } catch (error) {
      toast(`No se pudo imprimir: ${/fetch/i.test(error.message) ? 'no hay conexión con el servidor del local' : error.message}.`, true);
      return false;
    }
  }
  async function printEscPos(stationId, payload) { return sendToStation(stationId, payload, { interactive:true }); }

  // Cajón: solo tras un cobro en efectivo confirmado por el servidor (o
  // guardado offline), y solo si la estación de Caja lo tiene conectado.
  function isCashMethod(method) { return /efectivo/i.test(String(method || '')); }
  async function openCashDrawer({ reason = 'cobro' } = {}) {
    // Con servidor del local, el propio servidor abre el cajón al registrar el cobro.
    if (hub) return reason === 'prueba' ? sendViaHub('cash', null, { silent:true, drawer:true }) : true;
    const config = getHardwareConfig().find(item => item.id === 'cash');
    if (!config?.enabled || !config.drawer) return false;
    const ok = await sendToStation('cash', drawerKickBytes(), { interactive:true, silent:true });
    if (!ok) toast(`No se pudo abrir el cajón (${reason}). Revisa la impresora de Caja.`, true);
    return ok;
  }

  // Impresión automática de comandas: un único dispositivo del local (el que
  // tiene la impresora de cocina o el Print Bridge) la activa. Se imprime al
  // entrar un pedido QR en cocina o cuando el equipo lo envía a cocina; los
  // pedidos de pago inmediato no pasan por cocina y no se imprimen.
  function getPrintedOrders() { try { return new Set(JSON.parse(localStorage.getItem(PRINTED_KEY) || '[]')); } catch (_) { return new Set(); } }
  function markPrinted(set) { localStorage.setItem(PRINTED_KEY, JSON.stringify([...set].slice(-400))); }
  let autoPrintBusy = false;
  async function autoPrintKitchen() {
    const device = getDevicePrintSettings();
    const kitchenBrowser = getHardwareConfig().find(item => item.id === 'kitchen')?.connection === 'browser';
    if ((hub && !kitchenBrowser) || !device.autoPrintKitchen || autoPrintBusy) return; // con servidor del local imprime el servidor
    const printed = getPrintedOrders();
    const pending = (state.orders || []).filter(order => orderNeedsKitchenTicket(order) && !printed.has(order.id) && Number(order.createdAt || 0) >= Number(device.autoPrintSince || 0));
    const cancelled = window.KouzinaEscpos.takeCancelled(state.voids, printed);
    if (!pending.length && !cancelled.length) return;
    autoPrintBusy = true;
    try {
      markPrinted(printed);
      for (const gone of cancelled) {
        const ok = await sendToStation('kitchen', window.KouzinaEscpos.cancelTicketBytes(gone, { tables:state.tables }), { interactive:false, silent:true });
        if (!ok) toast(`Avisa a cocina: el pedido de ${gone.tableId} está anulado y no se ha podido imprimir.`, true);
      }
      for (const order of pending.reverse()) {
        printed.add(order.id); markPrinted(printed); // nunca dos veces, aunque falle
        const ok = await sendToStation('kitchen', kitchenTicketBytes(order), { interactive:false, silent:true });
        if (!ok) { toast(`Comanda ${order.id.slice(-6).toUpperCase()} no impresa: revisa la impresora de cocina e imprímela a mano.`, true); }
      }
    } finally { autoPrintBusy = false; }
  }

  // --- Facturación VERI*FACTU (vista Owner) --------------------------------
  // La factura se emite siempre en el servidor (Durable Object), que numera y
  // encadena las huellas. Aquí solo se configura, se consulta y se imprime.
  const VF_STATUS = { pendiente:'Pendiente de remisión', aceptado:'Aceptada por la AEAT', aceptado_errores:'Aceptada con errores', rechazado:'Rechazada por la AEAT (requiere subsanación)', sin_firmar:'Registrada, pendiente de firma', firmado:'Registrada y firmada (sin remisión)' };
  function printInvoice(invoice, { interactive = true } = {}) {
    return sendToStation('cash', invoiceTicket(invoice), { interactive, silent:!interactive });
  }
  // Tras un cobro: imprime la factura emitida si la Caja está configurada.
  function printIssuedInvoices(numSeries) {
    const cash = getHardwareConfig().find(item => item.id === 'cash');
    // Con servidor del local, la imprime el servidor (salvo con el diálogo de imprimir, que es de este dispositivo).
    if (!numSeries?.length || (hub && cash?.connection !== 'browser')) return;
    for (const numSerie of numSeries) {
      const invoice = (state.invoices || []).find(inv => inv.numSerie === numSerie);
      if (!invoice) continue;
      if (cash?.enabled || getHardwareConfig().some(item => item.enabled)) printInvoice(invoice);
      else toast(`Factura ${numSerie} emitida. Configura la impresora de Caja para imprimirla.`);
    }
  }
  function renderFiscal() {
    const f = state.fiscal || {};
    const invoices = state.invoices || [];
    const locked = Boolean(state.vfLast);
    $('#main').innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Edición Owner · Fiscal</div><h1 class="page-title">Facturación</h1><p class="page-subtitle">Factura simplificada con huella encadenada y QR tributario en cada cobro${f.mode === 'noverifactu' ? ', sin remisión a la AEAT' : ', con remisión VERI*FACTU'}.</p></div><div class="head-actions"><button class="btn btn-primary" data-action="save-fiscal">Guardar datos fiscales</button></div></div>
      ${f.entorno === 'produccion' ? '' : '<div class="inline-note">⚠️ <span><strong>Entorno de pruebas.</strong> Los tiques llevan el QR del entorno de pruebas de la AEAT y la marca "ENTORNO DE PRUEBAS". No uses este modo con clientes reales.</span></div>'}
      ${f.mode === 'noverifactu' ? renderSifStatus() : renderAeatStatus()}
      <div class="owner-layout">
        <section class="panel"><h2>Datos del emisor</h2>
          <label class="mod-label"><input id="fiscalEnabled" type="checkbox" ${f.enabled?'checked':''}> Emitir factura simplificada en cada cobro</label>
          <div class="form-field"><label for="fiscalNif">NIF</label><input id="fiscalNif" value="${esc(f.nif||'')}" ${locked?'disabled':''} placeholder="B12345674">${locked?'<span class="mod-label">Bloqueado: ya hay facturas emitidas con este NIF.</span>':''}</div>
          <div class="form-field"><label for="fiscalLegal">Razón social</label><input id="fiscalLegal" value="${esc(f.legalName||'')}" placeholder="Restaurante Ejemplo, S.L."></div>
          <div class="form-field"><label for="fiscalTrade">Nombre comercial</label><input id="fiscalTrade" value="${esc(f.tradeName||'')}" placeholder="${esc(PERFIL?.nombre || 'Nombre del restaurante')}"></div>
          <div class="form-field"><label for="fiscalAddress">Dirección</label><input id="fiscalAddress" value="${esc(f.address||'')}" placeholder="Calle, número, CP, localidad"></div>
          <div class="form-row"><div class="form-field"><label for="fiscalSeries">Serie</label><input id="fiscalSeries" value="${esc(f.series||'T')}" maxlength="10"></div>
          <div class="form-field"><label for="fiscalVat">IVA por defecto</label><select id="fiscalVat">${[10,21,4,5,0].map(r=>`<option value="${r}" ${Number(f.defaultVatRate??10)===r?'selected':''}>${r} %${r===10?' · hostelería':''}</option>`).join('')}</select></div></div>
          <div class="form-field"><label for="fiscalMode">Modalidad</label><select id="fiscalMode"><option value="verifactu" ${f.mode!=='noverifactu'?'selected':''}>VERI*FACTU: se envía cada factura a la AEAT</option><option value="noverifactu" ${f.mode==='noverifactu'?'selected':''}>Sin remisión: no se envía; cada registro se firma en el local</option></select><span class="mod-label">Sin remisión el tique no lleva «Factura verificable / VERI*FACTU», pero sí el QR (obligatorio). Hace falta el certificado del restaurante en el servidor del local. Si este año ya has emitido en VERI*FACTU, no puedes pasar a sin remisión hasta el 1 de enero.</span></div>
          <div class="form-field"><label for="fiscalEnv">Entorno</label><select id="fiscalEnv"><option value="pruebas" ${f.entorno!=='produccion'?'selected':''}>Pruebas (AEAT preproducción)</option><option value="produccion" ${f.entorno==='produccion'?'selected':''}>Producción</option></select></div>
          <p class="management-footnote">El IVA se aplica con precios IVA incluido. Si un producto lleva otro tipo, indícalo en su ficha de carta (campo IVA).</p>
        </section>
        <section class="panel"><div class="management-head"><div><h2>Últimas facturas</h2><p class="panel-intro">${invoices.length ? `Última: ${esc(invoices[0].numSerie)}` : 'Todavía no hay facturas.'}</p></div><button class="btn btn-small" data-action="verify-chain">Verificar cadena</button></div>
          ${invoices.slice(0,20).map(inv=>`<div class="admin-menu-row"><div class="admin-menu-main"><strong>${esc(inv.numSerie)} · ${money(inv.importeTotal)}${inv.customer ? ` · Factura a ${esc(inv.customer.name)}` : ''}</strong><span>${esc(new Date(inv.issuedAt).toLocaleString('es-ES'))} · ${esc(inv.method||'')} · ${esc(VF_STATUS[inv.verifactu?.estado]||inv.verifactu?.estado||'')}${inv.verifactu?.codigoError?` · error ${esc(inv.verifactu.codigoError)}: ${esc(inv.verifactu.descripcionError||'')}`:''}${inv.verifactu?.csv?` · CSV ${esc(inv.verifactu.csv)}`:''}</span></div><button class="btn btn-small" data-action="print-invoice" data-invoice="${esc(inv.numSerie)}">🖶 Reimprimir</button></div>`).join('')}
          <div class="modal-actions"><a class="btn btn-small" href="/api/invoices?shop=${encodeURIComponent(shop)}" target="_blank" rel="noopener">Exportar registro completo (JSON)</a></div>
        </section>
      </div>`;
  }
  function renderSifStatus() {
    const sif = state.sif || {};
    const pending = (sif.queue || []).length;
    const tone = sif.lastError ? 'background:#fdecea' : '';
    const next = sif.lastSummaryAt ? new Date(Number(sif.lastSummaryAt) + 6 * 3600 * 1000).toLocaleString('es-ES', { hour:'2-digit', minute:'2-digit', day:'2-digit', month:'2-digit' }) : '—';
    return `<div class="inline-note" style="${tone}"><span><strong>Sin remisión (no VERI*FACTU):</strong> ${Number(sif.signed || 0)} registro(s) firmados, ${pending} pendiente(s) de firma. Registro de eventos: ${Number(sif.seq || 0)} evento(s); próximo resumen ${esc(next)}.
      ${sif.lastError ? `<br>Atención: ${esc(sif.lastError)}` : ''}</span>
      <a class="btn btn-small" href="/api/sif/export?type=registros&shop=${encodeURIComponent(shop)}">Exportar registros</a>
      <a class="btn btn-small" href="/api/sif/export?type=eventos&shop=${encodeURIComponent(shop)}">Exportar eventos</a></div>`;
  }
  function renderAeatStatus() {
    const flow = state.vfFlow || {}, queue = state.vfQueue || [];
    const next = Number(flow.nextAt || 0) > Date.now() ? new Date(flow.nextAt).toLocaleTimeString('es-ES', { hour:'2-digit', minute:'2-digit', second:'2-digit' }) : 'en cuanto haya registros';
    const tone = flow.paused || flow.lastError ? 'background:#fdecea' : '';
    return `<div class="inline-note" style="${tone}"><span><strong>Remisión a la AEAT:</strong> ${queue.length} registro(s) pendiente(s).
      ${flow.lastSentAt ? `Último envío ${esc(new Date(flow.lastSentAt).toLocaleString('es-ES'))}${flow.lastCsv ? ` (CSV ${esc(flow.lastCsv)})` : ''}.` : 'Aún no se ha enviado nada.'}
      ${flow.paused ? '<strong>En pausa por un error en el mensaje; revísalo y pulsa "Enviar ahora".</strong>' : `Próximo envío: ${esc(next)} (la AEAT fija la espera entre envíos).`}
      ${flow.lastError ? `<br>Último error: ${esc(flow.lastError)}` : ''}</span>
      ${queue.length ? '<button class="btn btn-small" data-action="aeat-flush">Enviar ahora</button>' : ''}</div>`;
  }
  async function saveFiscal() {
    const patch = {
      enabled: $('#fiscalEnabled')?.checked === true,
      legalName: $('#fiscalLegal')?.value || '', tradeName: $('#fiscalTrade')?.value || '', address: $('#fiscalAddress')?.value || '',
      series: $('#fiscalSeries')?.value || 'T', defaultVatRate: Number($('#fiscalVat')?.value || 10), entorno: $('#fiscalEnv')?.value || 'pruebas',
      mode: $('#fiscalMode')?.value === 'noverifactu' ? 'noverifactu' : 'verifactu'
    };
    if (patch.mode === 'verifactu' && state.fiscal?.mode === 'noverifactu' && !confirm('Vas a pasar a VERI*FACTU: desde ahora cada factura se enviará a la AEAT y no podrás volver a «sin remisión» hasta el 1 de enero. ¿Continuar?')) return;
    if (!state.vfLast) patch.nif = $('#fiscalNif')?.value || '';
    if (patch.entorno === 'produccion' && state.fiscal?.entorno !== 'produccion' && !confirm('Vas a pasar a PRODUCCIÓN: las facturas tendrán validez fiscal y no se podrá volver a pruebas. ¿Continuar?')) return;
    if (offline) { toast('Los datos fiscales solo se pueden cambiar con conexión.', true); return; }
    const result = await commit({ type:'fiscal.update', patch });
    if (result.error) { toast(`No se guardó: ${result.serverError || result.error.message}`, true); return; }
    toast('Datos fiscales guardados');
  }

  function renderManagement() {
    const expenses=state.expenses||[], inventory=state.inventory||[];
    const today=window.KouzinaVentas.workDay(), monthKey=today.slice(0,7);
    const monthExpenses=expenses.filter(e=>(e.date||'').slice(0,7)===monthKey);
    const monthTotal=monthExpenses.reduce((s,e)=>s+Number(e.amount||0),0);
    const cashOut=monthExpenses.filter(e=>e.method==='cash').reduce((s,e)=>s+Number(e.amount||0),0);
    const supplierTotals={}; expenses.forEach(e=>{const n=e.supplier||e.payee||'Sin proveedor';supplierTotals[n]=(supplierTotals[n]||0)+Number(e.amount||0);});
    const coverage=inventory.map(item=>{const daily=Number(item.avgWeeklyUse||0)/7,qty=Number(item.quantity||0),days=daily>0?qty/daily:null,lead=Number(item.deliveryDays??7),buffer=Number(item.alertDays??2);return {...item,daily,days,suggested:Math.max(0,Math.ceil(daily*(lead+buffer)-qty)),needs:daily>0&&days<=lead+buffer};});
    const alerts=coverage.filter(i=>i.needs);
    // Otro aparato que cobra repinta esta pantalla: lo que se está escribiendo se conserva.
    const typed=$$('#main [id^="expense"]').map(el=>[el.id,el.value]), focused=document.activeElement?.id;
    $('#main').innerHTML=`
      <div class="page-head"><div><div class="page-kicker">Edición Owner · Finanzas y operaciones</div><h1 class="page-title">Gastos y reposición</h1><p class="page-subtitle">Gastos, salidas de caja, pagos a proveedores y previsión de reposición.</p></div><div class="head-actions"><button class="btn" data-view="inventory">Inventario + IA</button></div></div>
      <div class="summary-strip"><div class="summary-card"><div><span>Gastos del mes</span><strong>${money(monthTotal)}</strong></div><div class="summary-icon">€</div></div><div class="summary-card"><div><span>Salidas en efectivo</span><strong>${money(cashOut)}</strong></div><div class="summary-icon">↘</div></div><div class="summary-card"><div><span>Proveedores / destinatarios</span><strong>${Object.keys(supplierTotals).length}</strong></div><div class="summary-icon">▤</div></div><div class="summary-card"><div><span>Alertas de reposición</span><strong>${alerts.length}</strong></div><div class="summary-icon">◷</div></div></div>
      <section class="panel management-section"><div class="management-head"><div><h2>Registrar una salida de caja o gasto</h2><p class="panel-intro">Compras, ingredientes, publicidad, patrocinios y pagos sin factura. Lo pagado en efectivo se descuenta de la caja abierta.</p></div></div>
        <div class="form-row"><div class="form-field"><label>Concepto</label><input id="expenseConcept" placeholder="Ej. Compra de pan / patrocinio local"></div><div class="form-field"><label>Importe (€)</label><input id="expenseAmount" inputmode="decimal" autocomplete="off" placeholder="15,00"></div><div class="form-field"><label>Fecha</label><input id="expenseDate" type="date" value="${today}"></div><div class="form-field"><label>Categoría</label><select id="expenseCategory"><option>Ingredientes</option><option>Bebidas</option><option>Publicidad y patrocinio</option><option>Transporte</option><option>Suministros</option><option>Otros</option></select></div><div class="form-field"><label>Proveedor / destinatario</label><input id="expenseSupplier" placeholder="Panadería, Coca-Cola, asociación"></div><div class="form-field"><label>Forma de pago</label><select id="expenseMethod"><option value="cash">Efectivo · sale de caja</option><option value="card">Tarjeta</option><option value="transfer">Transferencia</option><option value="other">Otro</option></select></div><div class="form-field"><label>Justificante</label><select id="expenseReceipt"><option value="invoice">Factura</option><option value="receipt">Ticket / recibo</option><option value="note">Nota / comprobante simple</option><option value="none">Sin justificante</option></select></div><div class="form-field"><label>Referencia / nota</label><input id="expenseNote" placeholder="N.º factura, motivo o autorización"></div></div>
        <div class="head-actions"><button class="btn btn-primary" data-action="expense-create">Registrar gasto y salida</button></div></section>
      <div class="management-grid"><section class="panel"><div class="management-head"><div><h2>Gastos por proveedor</h2><p class="panel-intro">Acumulado según los movimientos registrados.</p></div></div>${Object.entries(supplierTotals).length?Object.entries(supplierTotals).sort((a,b)=>b[1]-a[1]).map(([n,v])=>`<div class="demo-line"><span>${esc(n)}</span><strong>${money(v)}</strong></div>`).join(''):'<div class="empty-state">Todavía no hay gastos registrados.</div>'}</section>
      <section class="panel"><div class="management-head"><div><h2>Últimos movimientos</h2><p class="panel-intro">Incluye facturas, tickets, notas y gastos sin justificante.</p></div></div>${expenses.length?expenses.slice(0,12).map(e=>`<div class="supplier-demo"><div><strong>${esc(e.concept)}</strong><small>${esc(e.supplier||e.category)} · ${esc(e.date||'')}</small><small>${esc(e.receiptLabel||'Sin justificante')} · ${esc(e.note||'')}</small></div><div class="supplier-meta"><strong>${money(e.amount)}</strong><small>${e.method==='cash'?'Caja':e.method==='card'?'Tarjeta':e.method==='transfer'?'Transferencia':'Otro'}</small></div></div>`).join(''):'<div class="empty-state">No hay movimientos todavía.</div>'}</section></div>
      <section class="panel management-section"><div class="management-head"><div><h2>Alertas inteligentes de reposición</h2><p class="panel-intro">Define consumo semanal, plazo de entrega y días de seguridad por ingrediente.</p></div></div>
      ${coverage.length?`<div class="management-table-wrap"><table class="management-table"><thead><tr><th>Ingrediente</th><th>Stock</th><th>Consumo semanal</th><th>Entrega (días)</th><th>Seguridad</th><th>Cobertura</th><th>Reponer</th></tr></thead><tbody>${coverage.map(item=>`<tr><td><strong>${esc(item.name)}</strong><input style="width:130px" placeholder="Proveedor habitual" data-stock-field="supplier" data-id="${esc(item.id)}" value="${esc(item.supplier||'')}"></td><td>${Number(item.quantity||0)} ${esc(item.unit||'uds.')}</td><td><input style="width:76px" inputmode="decimal" autocomplete="off" data-stock-field="avgWeeklyUse" data-id="${esc(item.id)}" value="${numberText(item.avgWeeklyUse||0)}"></td><td><input style="width:58px" type="number" min="0" data-stock-field="deliveryDays" data-id="${esc(item.id)}" value="${Number(item.deliveryDays??7)}"></td><td><input style="width:58px" type="number" min="0" data-stock-field="alertDays" data-id="${esc(item.id)}" value="${Number(item.alertDays??2)}"></td><td><span class="management-status ${item.needs?'is-alert':'is-ok'}">${item.days==null?'Configura consumo':item.days.toFixed(1)+' días'}</span></td><td><strong>${item.needs?item.suggested+' '+esc(item.unit||'uds.'):'—'}</strong></td></tr>`).join('')}</tbody></table></div><div class="head-actions"><button class="btn btn-primary" data-action="save-replenishment">Guardar alertas y previsión</button></div>`:'<div class="empty-state">Añade ingredientes en Inventario + IA para configurar alertas.</div>'}
      ${alerts.length?`<div class="inline-note"><strong>Necesitan revisión:</strong> ${alerts.map(i=>esc(i.name)+' ('+(i.days.toFixed(1)+' días')+')').join(' · ')}</div>`:'<div class="inline-note">No hay alertas de reposición con los parámetros configurados.</div>'}</section>
      <div class="inline-note"><strong>Nota:</strong> el registro interno de un gasto sin factura no sustituye la documentación fiscal exigible. Conserva el justificante disponible y consulta a tu gestoría sobre su tratamiento.</div>`;
    for (const [id,value] of typed) { const el=document.getElementById(id); if (el) el.value=value; }
    if (typed.some(([id])=>id===focused)) document.getElementById(focused)?.focus();
  }
  function effectiveExpiry(item) { const dates=[item.expiry].filter(Boolean); if(item.opened && Number(item.postOpenDays)>0){const d=new Date(item.opened+'T12:00:00');d.setDate(d.getDate()+Number(item.postOpenDays));dates.push(d.toISOString().slice(0,10));} return dates.sort()[0]||''; }
  function daysUntil(date) { if (!date) return 9999; return Math.ceil((new Date(date+'T23:59:59').getTime()-Date.now())/86400000); }

  function renderInventory() {
    const items = state.inventory || [];
    const bottles = items.filter(i=>i.kind==='bottle');
    loadBackoffice();
    const value = items.reduce((t,i)=>t+itemValue(i),0);
    const monthAgo = Date.now()-30*86400000;
    const waste = (state.waste||[]).filter(w=>Number(w.at)>=monthAgo);
    const wasteCost = waste.reduce((t,w)=>t+Number(w.cost||0),0);
    const lastCount = (state.stockCounts||[])[0];
    $('#main').innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Inventario · OCR + VLM</div><h1 class="page-title">Inventario y control de botellas</h1><p class="page-subtitle">Fotografía facturas, etiquetas o botellas. Revisa la lectura de IA antes de incorporar cambios.</p></div><div class="head-actions"><button class="btn" data-action="buy-count">☑ Recuento</button><button class="btn" data-action="buy-note-new">📷 Albarán</button><button class="btn" data-action="inventory-add">＋ Añadir manualmente</button><button class="btn btn-primary" data-action="inventory-scan">▧ Capturar con cámara</button></div></div>
      <div class="summary-strip"><div class="summary-card"><div><span>Valor en stock</span><strong>${money(value)}</strong></div><div class="summary-icon">€</div></div><div class="summary-card"><div><span>Mermas 30 días</span><strong>${money(wasteCost)}</strong></div><div class="summary-icon">🗑</div></div><div class="summary-card"><div><span>Referencias</span><strong>${items.length}</strong></div><div class="summary-icon">▤</div></div><div class="summary-card"><div><span>Caducan en 3 días</span><strong>${items.filter(i=>daysUntil(effectiveExpiry(i))<=3).length}</strong></div><div class="summary-icon">◷</div></div><div class="summary-card"><div><span>Botellas</span><strong>${bottles.length}</strong></div><div class="summary-icon">♜</div></div><div class="summary-card"><div><span>Raciones estimadas</span><strong>${bottles.reduce((n,b)=>n+Math.floor((Number(b.remainingMl)||0)/(Number(b.servingMl)||50)),0)}</strong></div><div class="summary-icon">◉</div></div></div>
      ${window.KouzinaReservas?.linked() ? '<div class="inline-note"><span>Este stock es el mismo que ves en Lovable. Las ventas, compras, mermas y recuentos de Kouzina se envían allí solos.</span></div>' : ''}
      <section class="panel"><div class="menu-section-head"><h2>Captura OCR + VLM</h2><span class="mod-label">Lectura asistida · revisión humana</span></div><p class="panel-intro">OCR lee texto impreso (nombre, lote, cantidad y caducidad); VLM interpreta el contexto visual y estima el nivel de líquido de las botellas. Se necesita configurar Cloudflare Workers AI.</p><div class="inline-note"><span><strong>Guía rápida:</strong> 1) fotografía la etiqueta o factura; 2) revisa nombre, lote, cantidad y caducidad; 3) confirma antes de guardar. La lectura automática es una propuesta, no un registro definitivo.</span></div><div class="form-row"><label class="upload-card">📷 <strong>Factura / etiqueta / producto</strong><small>Cámara del móvil o archivo · JPG, PNG o WebP · hasta 5 MB</small><input id="inventoryImage" type="file" accept="image/*" capture="environment" hidden></label><label class="upload-card">🍾 <strong>Foto de botella</strong><small>Cámara del móvil o archivo · estima el volumen restante</small><input id="bottleImage" type="file" accept="image/*" capture="environment" hidden></label></div><div class="form-field"><label for="barcodeInput">Código de barras (EAN/UPC) ⓘ</label><div class="form-row"><input id="barcodeInput" inputmode="numeric" autocomplete="off" placeholder="Introduce o pega el código"><button class="btn" type="button" data-action="barcode-add">Añadir código</button></div><small class="mod-label">Se guarda como referencia; no consulta aún un catálogo externo.</small></div><div id="scanResult" class="scan-result" hidden></div></section>
      <section class="panel"><div class="menu-section-head"><h2>Existencias y caducidades</h2><span class="mod-label">${items.length} referencias</span></div>${items.length ? items.map(i=>`<div class="inventory-row"><div class="inventory-info"><strong>${esc(i.name)}</strong><small>${fmtQty(i.quantity)} ${esc(i.unit||'unidades')}${itemValue(i)?` · ${money(itemValue(i))}`:''}${unitCostOf(i)?` · ${money(unitCostOf(i))}/${esc(i.costUnit||i.unit||'')}`:''}${i.supplier?` · ${esc(i.supplier)}`:''}${Number(i.yieldPct)>0&&Number(i.yieldPct)<100?` · rendimiento ${Number(i.yieldPct)} %`:''}</small>${Number(i.minStock)>0&&Number(i.quantity||0)<=Number(i.minStock)?`<small class="expiry-alert">Por debajo del mínimo (${fmtQty(i.minStock)} ${esc(i.unit||'')})</small>`:''}${effectiveExpiry(i)?`<small class="${daysUntil(effectiveExpiry(i))<=3?'expiry-alert':''}">Consumo recomendado antes de: ${esc(effectiveExpiry(i))} ${daysUntil(effectiveExpiry(i))<=3?'· revisar pronto':''}</small>`:''}${i.kind==='bottle'?`<small>Restante: ${Number(i.remainingMl||0)} ml · ${Math.floor((Number(i.remainingMl)||0)/(Number(i.servingMl)||50))} copas de ${Number(i.servingMl)||50} ml</small>`:''}</div><div class="row-actions"><button class="btn btn-small" data-action="buy-waste" data-id="${esc(i.id)}">Merma</button><button class="btn btn-small" data-edit-inventory="${esc(i.id)}">Editar</button></div></div>`).join('') : '<div class="empty-state">Aún no hay productos. Añade uno o captura una factura.</div>'}</section>
      <div class="management-grid"><section class="panel"><div class="menu-section-head"><h2>Mermas</h2><span class="mod-label">${money(wasteCost)} en 30 días</span></div>${waste.length?waste.slice(0,10).map(w=>`<div class="demo-line"><span>${esc(w.name)} · ${fmtQty(w.qty)} ${esc(w.unit)} · ${esc(w.reason)}<br><small class="mod-label">${new Date(w.at).toLocaleDateString('es-ES')}${w.note?' · '+esc(w.note):''}</small></span><strong>${money(w.cost)}</strong></div>`).join(''):'<div class="empty-state">Sin mermas registradas. Pulsa «Merma» en un producto cuando se tire algo.</div>'}</section>
      <section class="panel"><div class="menu-section-head"><h2>Recuentos</h2><span class="mod-label">${lastCount?'Último: '+new Date(lastCount.at).toLocaleDateString('es-ES'):'Sin recuentos'}</span></div>${lastCount?`<div class="inline-note ${lastCount.diffValue<0?'is-warn':''}"><span>Diferencia con el stock teórico: <strong>${money(lastCount.diffValue)}</strong>${lastCount.note?' · '+esc(lastCount.note):''}</span></div>${lastCount.lines.filter(l=>l.diff).sort((a,b)=>a.value-b.value).slice(0,8).map(l=>`<div class="demo-line"><span>${esc(l.name)}: ${fmtQty(l.expected)} → ${fmtQty(l.counted)} ${esc(l.unit)}</span><strong class="${l.value<0?'buy-bad-text':''}">${money(l.value)}</strong></div>`).join('')}`:'<div class="empty-state">Haz un recuento (por ejemplo, cada lunes o a fin de mes) para ver lo que falta frente a lo que se ha vendido.</div>'}</section></div>
      <section class="panel"><div class="menu-section-head"><h2>Insights IA</h2><span class="mod-label">Recomendaciones, no decisiones automáticas</span></div><p class="panel-intro">Cruza caducidades, frescura relativa, existencias y ventas para sugerir qué promocionar o comprar menos.</p><button class="btn btn-primary" data-action="generate-insights">✦ Generar recomendaciones</button><div id="insightsResult" class="insights-result"></div></section>`;
  }

  function renderKitchen() {
    const orders = state.orders || [];
    const groups = [
      { id:'preparing', title:'En cocina', statuses:['new','preparing'] },
      { id:'ready', title:'Listos para cobrar', statuses:['ready'] }
    ];
    $('#main').innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Comandero y caja</div><h1 class="page-title">Cocina y caja</h1><p class="page-subtitle">Las comandas aparecen aquí cuando el cliente confirma su pedido. Marca cada plato al terminar.</p></div><div class="head-actions"><span class="connection-pill ${offline ? 'is-offline' : ''}"><i></i><span>${offline ? 'Sin conexión' : 'Sincronización activa'}</span></span>${moduleOn('marketing') ? '<button class="btn" data-action="loy-open-stamp">⭐ Fidelidad</button>' : ''}<button class="btn" data-action="pickup-kiosk">Tótem de recogida</button><button class="btn" data-action="caja-ir">€ Ir a la caja</button><button class="btn" data-action="refresh">↻ Actualizar</button></div></div>
      ${callChips()}
      <div class="kitchen-columns">${groups.map(group => {
        const items = orders.filter(order => group.statuses.includes(order.status));
        return `<section class="kitchen-column"><div class="column-head"><strong>${group.title}</strong><span class="count-badge">${items.length}</span></div>${items.length ? items.map(order => renderTicket(order)).join('') : '<div class="empty-state">Sin comandas</div>'}</section>`;
      }).join('')}</div>
      ${window.KouzinaVentas?.boxBlock() || ''}
    `;
  }

  function courseDetailsMarkup(item){
    if(Array.isArray(item.courses)&&item.courses.length)return item.courses.map(course=>`<small class="ticket-mods"><strong>${esc(course.courseName)}:</strong> ${esc(course.optionName)}${Number(course.supplement)>0?` (+${money(course.supplement)})`:''}</small>`).join('');
    return item.modifiers?.length?`<small class="ticket-mods">${esc(item.modifiers.join(', '))}</small>`:'';
  }

  function renderTicket(order) {
    const label = order.tableId || 'Para recoger';
    return `<article class="ticket"><div class="ticket-head"><div><div class="ticket-id">${esc(label)}</div><div class="ticket-time">${esc(order.id.slice(-6).toUpperCase())} · ${timeAgo(order.createdAt)}</div></div><span class="ticket-type">${order.instant ? '⚡ Pago inmediato' : order.source === 'qr' ? 'QR' : 'Equipo'}</span></div>
      <div class="ticket-items">${order.items.map((item,index) => `<label class="ticket-line ${item.done ? 'is-done' : ''}"><input type="checkbox" data-order-item="${esc(order.id)}" data-index="${index}" ${item.done ? 'checked' : ''}><span>${esc(item.qty)} × ${esc(item.name)}${courseDetailsMarkup(item)}</span></label>`).join('')}</div>
      <div class="ticket-foot"><span class="ticket-total">${money(order.remainingTotal ?? order.total)}</span><button class="btn btn-small" data-action="print-order" data-id="${esc(order.id)}">🖶 Imprimir</button>${order.status === 'preparing' ? '<span class="ticket-type">Marca los platos al terminar</span>' : `<button class="btn btn-primary btn-small" data-pay-order="${esc(order.id)}">Cobrar</button>`}</div>
      ${order.pickupCode ? `<div class="ticket-note">Recogida · código ${esc(order.pickupCode)}${order.pickupArrived ? ' · cliente en el local' : ''}</div>` : ''}
    </article>`;
  }

  function cartTotal() { return cart.reduce((sum, item) => sum + item.total * item.qty, 0); }
  // Alta, edición y baja de productos y categorías sin conexión: las mismas reglas que src/worker.js.
  const plainName = value => String(value || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
  function saveMenuItem(menu, action) {
    const name = String(action.name || '').trim().slice(0, 80);
    if (!name) return 'Invalid name';
    if (action.price === '' || action.price == null || !Number.isFinite(Number(action.price))) return 'Invalid price';
    const price = Math.round(Math.max(0, Math.min(100000, Number(action.price))) * 100) / 100;
    const description = String(action.description || '').trim().slice(0, 300);
    const catName = String(action.categoryName || '').trim().slice(0, 40);
    let cat = menu.find(c => c.id === action.categoryId) || (catName ? menu.find(c => plainName(c.name) === plainName(catName)) : null);
    if (!cat) {
      if (!catName) return 'Invalid category';
      if (menu.length >= 40) return 'Too many categories';
      let cid = plainName(catName).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'categoria';
      for (let n = 2; menu.some(c => c.id === cid); n++) cid = `${cid.replace(/-\d+$/, '')}-${n}`;
      cat = { id:cid, name:catName, icon:'🍴', items:[] };
      menu.push(cat);
    }
    let item = null, from = null;
    for (const c of menu) { const found = c.items.find(i => i.id === action.id); if (found) { item = found; from = c; } }
    if (!item) {
      const id = String(action.id || '').replace(/[^a-z0-9-]/gi, '').slice(0, 60);
      if (!id) return 'Invalid id';
      if (menu.reduce((sum, c) => sum + c.items.length, 0) >= 500) return 'Too many items';
      item = { id, name, price, description, modifiers:[] };
      cat.items.push(item);
    } else if (from !== cat) { from.items = from.items.filter(i => i !== item); cat.items.push(item); }
    item.name = name; item.price = price; item.description = description;
    if ([0, 4, 5, 10, 21].includes(Number(action.vatRate)) && action.vatRate !== '' && action.vatRate != null) item.vatRate = Number(action.vatRate); else delete item.vatRate;
    if (Array.isArray(action.allergens)) item.allergens = EU_ALLERGENS.map(([allergen]) => allergen).filter(allergen => action.allergens.includes(allergen));
    else if (action.allergens === null) delete item.allergens;
    return null;
  }
  function saveCategory(menu, action) {
    const cat = menu.find(c => c.id === action.id), name = String(action.name || '').trim().slice(0, 40), icon = String(action.icon || '').trim().slice(0, 12);
    if (!cat || !name || menu.some(c => c !== cat && plainName(c.name) === plainName(name))) return;
    cat.name = name; if (icon) cat.icon = icon;
  }
  function removeMenuItem(menu, id) {
    for (const c of menu) { const before = c.items.length; c.items = c.items.filter(i => i.id !== id); if (c.items.length !== before) return null; }
    return 'ese plato ya no está en la carta';
  }
  function findMenuItem(itemId) { for (const cat of state.menu) { const found = cat.items.find(item => item.id === itemId); if (found) return found; } return null; }

  function addItem(itemId, special = null) {
    const item = findMenuItem(itemId);
    if (!item || item.available === false) return;
    const chosen=(selectedMods[itemId]||[]).map(id=>(item.modifiers||[]).find(m=>m.id===id)).filter(Boolean);
    const courses=(item.courses||[]).map(course=>{const option=(course.options||[]).find(o=>o.id===packageSelections[itemId]?.[course.id]&&o.available!==false);if(course.required!==false&&!option)return {missing:course.name};return option?{courseId:course.id,courseName:course.name,optionId:option.id,optionName:option.name,supplement:Number(option.supplement)||0}:null;}).filter(Boolean);
    const missing=courses.find(x=>x.missing);if(missing){toast(`Selecciona: ${missing.missing}`,true);return;}
    if (special) chosen.push({ id:'especial', name:`${special.name}${special.price > 0 ? ` (+${money(special.price)})` : ''}`, price:special.price });
    const extra=courses.reduce((sum,x)=>sum+x.supplement,0),baseTotal=Number(item.price)+chosen.reduce((sum,m)=>sum+Number(m.price||0),0)+extra;
    const labels=[...courses.map(x=>`${x.courseName}: ${x.optionName}${x.supplement>0?` (+${money(x.supplement)})`:''}`),...chosen.map(m=>m.name)],key=`${item.id}:${labels.slice().sort().join('|')}`;
    if (staffTableMode && activeTable) {
      // En la mesa no hay "Guardar pedido": cada producto se guarda al momento.
      const newId = crypto.randomUUID ? crypto.randomUUID() : `o-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
      selectedMods[itemId] = [];
      commit({ type:'table.item.add', tableId:activeTable, orderId:newId, item:{ itemId:item.id, name:item.name, qty:1, modifiers:labels, courses, lineTotal:Math.round(baseTotal*100)/100 } }).then(result => {
        if (result.error) { toast(`No se pudo añadir: ${result.serverError || result.error.message || 'error del servidor'}`, true); return; }
        if (staffTableMode) renderTableOrderModal();
        toast(`Añadido a la mesa ${activeTable}: ${item.name}`);
      });
      return;
    }
    const existing=cart.find(line=>line.key===key);if(existing)existing.qty+=1;else cart.push({key,itemId:item.id,name:item.name,unit:Number(item.price),modifiers:labels,courses,modifierTotal:extra+chosen.reduce((sum,m)=>sum+Number(m.price||0),0),total:baseTotal,qty:1});
    if (staffTableMode) renderTableOrderModal(); else renderCustomerOrder();
    refreshReelsCart();
    toast(`Añadido al pedido: ${item.name}`);
  }

  function openPackageEditor(itemId){const item=findMenuItem(itemId);if(!item)return;editingPackageId=itemId;const courses=item.courses?.length?item.courses:[{name:'Primer plato',required:true,options:[]},{name:'Segundo plato',required:true,options:[]},{name:'Postre',required:true,options:[]}];const fields=courses.map((c,i)=>`<section class="panel" style="padding:12px;margin:10px 0"><div class="form-field"><label>Nombre del tiempo</label><input data-course-name="${i}" value="${esc(c.name)}"></div><label class="checkbox-line"><input type="checkbox" data-course-required="${i}" ${c.required!==false?'checked':''}> Obligatorio</label><div class="form-field"><label>Opciones (una por línea: nombre | suplemento €)</label><textarea rows="4" data-course-options="${i}">${esc((c.options||[]).map(o=>o.name+' | '+numberText(o.supplement||0)).join('\n'))}</textarea></div></section>`).join('');showModal(`<div class="modal-head"><div><h2>Configurar menú · ${esc(item.name)}</h2><p>Precio base más suplementos según la opción elegida.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="form-field"><label>Precio base (€)</label><input id="packageBasePrice" inputmode="decimal" autocomplete="off" value="${numberText(item.price||0)}"></div><div id="packageCourseFields">${fields}</div><button class="btn btn-small" data-action="package-add-course">＋ Añadir tiempo</button><div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="package-save">Guardar menú</button></div>`,true);}
  function addPackageCourseField(){const wrap=$('#packageCourseFields'),i=wrap.querySelectorAll('[data-course-name]').length,section=document.createElement('section');section.className='panel';section.style.padding='12px';section.innerHTML=`<div class="form-field"><label>Nombre del tiempo</label><input data-course-name="${i}" value="Nuevo tiempo"></div><label class="checkbox-line"><input type="checkbox" data-course-required="${i}" checked> Obligatorio</label><div class="form-field"><label>Opciones (una por línea: nombre | suplemento €)</label><textarea rows="3" data-course-options="${i}"></textarea></div>`;wrap.append(section);}
  async function savePackageEditor(){const courses=[...document.querySelectorAll('[data-course-name]')].map((input,i)=>{const name=input.value.trim(),raw=document.querySelector(`[data-course-options="${i}"]`)?.value||'',options=raw.split('\n').map(x=>x.trim()).filter(Boolean).map((line,j)=>{const p=line.split('|');return {id:`opt-${i}-${j}`,name:p[0].trim(),supplement:readNumber({value:p[1],focus(){}}),available:true};}).filter(o=>o.name);return {id:`course-${i}`,name,required:document.querySelector(`[data-course-required="${i}"]`)?.checked!==false,options};}).filter(c=>c.name);if(!courses.length||courses.some(c=>c.required&&!c.options.length)){toast('Cada tiempo obligatorio necesita opciones.',true);return;}const result=await commit({type:'menu.package.update',itemId:editingPackageId,price:readNumber($('#packageBasePrice')),courses});closeModal();toast(result.offline?'Guardado localmente; pendiente de sincronizar.':'Menú configurado y guardado.');}
  // ── Carta en vídeo ────────────────────────────────────────────────────────
  // Foto y vídeo por producto (R2), editor en la vista Carta y visor vertical tipo reels
  // en la carta del cliente. El vídeo puede generarse con IA a partir de la foto.
  let mediaEditingId = null;
  let mediaBusy = '';
  let mediaPollTimer = null;
  let reelsObserver = null;
  let reelsMuted = true;
  const mediaUrlOk = value => typeof value === 'string' && /^\/media\/[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9.-]+$/.test(value);
  const hasMedia = item => mediaUrlOk(item.photo) || mediaUrlOk(item.video);
  const videoJobActive = item => ['IN_QUEUE','IN_PROGRESS'].includes(item?.videoJob?.status);
  function reelItems() {
    return state.menu.flatMap(cat => (cat.items || []).filter(item => item.available !== false && hasMedia(item)).map(item => ({ item, cat })));
  }
  function renderMenuMedia(item) {
    if (!hasMedia(item)) return '';
    const poster = mediaUrlOk(item.photo) ? `<img src="${esc(item.photo)}" alt="" loading="lazy" decoding="async">` : `<video src="${esc(item.video)}#t=0.1" muted playsinline preload="metadata"></video>`;
    return `<button type="button" class="menu-media" data-action="reels-open" data-item-id="${esc(item.id)}" aria-label="Ver ${esc(item.name)}${mediaUrlOk(item.video) ? ' en vídeo' : ''}">${poster}${mediaUrlOk(item.video) ? '<span class="menu-media-play" aria-hidden="true">▶</span>' : ''}</button>`;
  }
  function renderReelsLauncher() {
    const items = reelItems();
    if (!items.length) return '';
    const videos = items.filter(entry => mediaUrlOk(entry.item.video)).length;
    return `<button type="button" class="reels-launcher" data-action="reels-open"><span class="reels-launcher-icon" aria-hidden="true">▶</span><span><strong>Carta en vídeo</strong><small>${videos ? `${videos} ${videos === 1 ? 'plato' : 'platos'} en vídeo` : `${items.length} ${items.length === 1 ? 'plato' : 'platos'} con foto`} · desliza para verlos</small></span></button>`;
  }
  function mediaStatusLabel(item) {
    const bits = [];
    if (mediaUrlOk(item.photo)) bits.push('📷 Foto');
    if (mediaUrlOk(item.video)) bits.push(item.videoSource === 'ai' ? '🎬 Vídeo IA' : '🎬 Vídeo');
    if (videoJobActive(item)) bits.push('✨ Generando vídeo…');
    return bits.length ? ' · ' + bits.join(' · ') : '';
  }

  function openMediaEditor(itemId) {
    const item = findMenuItem(itemId); if (!item) return;
    mediaEditingId = itemId;
    const job = item.videoJob;
    const jobNote = videoJobActive(item)
      ? `<div class="inline-note">✨ <span><strong>Generando vídeo con IA…</strong> Suele tardar entre 1 y 4 minutos. Puedes cerrar esta ventana; el vídeo aparecerá solo en la carta.</span></div>`
      : job?.status === 'FAILED' ? `<div class="inline-note is-warn">⚠️ <span><strong>No se pudo generar el vídeo.</strong> ${esc(job.error || '')}</span></div>` : '';
    const busy = mediaBusy ? `<div class="inline-note">⏳ <span>${esc(mediaBusy)}</span></div>` : '';
    showModal(`<div class="modal-head"><div><h2>Foto y vídeo · ${esc(item.name)}</h2><p>Se muestran en la carta QR y en la carta en vídeo.</p></div><button class="icon-close" data-action="media-close">×</button></div>
      <div class="media-editor">
        <section class="media-slot"><div class="menu-section-head"><h3>Foto del plato</h3>${mediaUrlOk(item.photo) ? '<button class="btn btn-small" data-action="media-remove" data-kind="photo">Quitar</button>' : ''}</div>
          <div class="media-preview">${mediaUrlOk(item.photo) ? `<img src="${esc(item.photo)}" alt="Foto de ${esc(item.name)}">` : '<span>Sin foto</span>'}</div>
          <label class="upload-card">📷 <strong>${mediaUrlOk(item.photo) ? 'Cambiar foto' : 'Subir foto'}</strong><small>Cámara o archivo · se convierte a JPG</small><input type="file" accept="image/*" capture="environment" data-media-upload="photo" hidden></label>
        </section>
        <section class="media-slot"><div class="menu-section-head"><h3>Vídeo del plato</h3>${mediaUrlOk(item.video) ? '<button class="btn btn-small" data-action="media-remove" data-kind="video">Quitar</button>' : ''}</div>
          <div class="media-preview media-preview-video">${mediaUrlOk(item.video) ? `<video src="${esc(item.video)}" ${mediaUrlOk(item.photo) ? `poster="${esc(item.photo)}"` : ''} controls muted loop playsinline preload="metadata"></video>` : '<span>Sin vídeo</span>'}</div>
          <label class="upload-card">🎬 <strong>${mediaUrlOk(item.video) ? 'Cambiar vídeo' : 'Subir vídeo'}</strong><small>Vertical, 5–15 s · MP4 hasta 80 MB</small><input type="file" accept="video/mp4,video/webm,video/quicktime" data-media-upload="video" hidden></label>
          <button class="btn btn-primary media-ai-btn" data-action="media-ai" ${!mediaUrlOk(item.photo) || videoJobActive(item) || mediaBusy ? 'disabled' : ''}>✨ Generar vídeo con IA desde la foto</button>
          <small class="mod-label">${mediaUrlOk(item.photo) ? 'Crea un clip de 5 s a partir de la foto. Revísalo antes de dejarlo en la carta.' : 'Sube primero una foto del plato.'}</small>
        </section>
      </div>
      ${busy}${jobNote}
      <div class="inline-note">💡 <span>Si grabas con iPhone, activa <strong>Ajustes › Cámara › Formatos › Más compatible</strong> para que el vídeo se vea también en Android.</span></div>
      <div class="modal-actions"><button class="btn" data-action="media-close">Cerrar</button></div>`, true);
    scheduleMediaPoll();
  }

  function scheduleMediaPoll() {
    clearTimeout(mediaPollTimer);
    const item = mediaEditingId && findMenuItem(mediaEditingId);
    if (!item || !videoJobActive(item)) return;
    mediaPollTimer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/ai/video/status?shop=${encodeURIComponent(shop)}&item=${encodeURIComponent(item.id)}`);
        const data = await res.json().catch(() => ({}));
        if (data.state) { state = normalizeRemoteState(data.state); saveLocalState(); render(); }
        if (data.job?.status === 'COMPLETED') toast(`Vídeo de ${item.name} listo`);
        if (data.job?.status === 'FAILED') toast('No se pudo generar el vídeo', true);
      } catch (_) { /* se reintenta en la siguiente vuelta */ }
      if (mediaEditingId === item.id && $('#modalRoot .media-editor')) openMediaEditor(item.id);
    }, 6000);
  }

  // Reduce y convierte la foto a JPG (Kling y la carta no necesitan más de 1280 px).
  async function prepareMenuPhoto(file) {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation:'from-image' });
      const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
      if (blob) return blob;
    } catch (_) { /* navegador sin createImageBitmap: se envía tal cual */ }
    return file;
  }

  async function mediaRequest(method, path, body, contentType) {
    if (offline || !navigator.onLine) { toast('Necesitas conexión para subir fotos o vídeos.', true); return null; }
    const res = await fetch(path, { method, headers: contentType ? { 'content-type': contentType } : {}, body });
    const data = await res.json().catch(() => ({}));
    if (data.state) { state = normalizeRemoteState(data.state); saveLocalState(); render(); }
    if (!res.ok && res.status !== 202) { toast(data.error || `Error ${res.status}`, true); return null; }
    return data;
  }

  async function uploadMenuMedia(itemId, kind, file) {
    if (!file) return;
    if (kind === 'video' && file.size > 80 * 1024 * 1024) { toast('El vídeo supera 80 MB. Recórtalo o grábalo en 1080p.', true); return; }
    mediaBusy = kind === 'photo' ? 'Subiendo foto…' : 'Subiendo vídeo… no cierres esta ventana.';
    openMediaEditor(itemId);
    try {
      const blob = kind === 'photo' ? await prepareMenuPhoto(file) : file;
      const type = kind === 'video' && !blob.type ? 'video/mp4' : (blob.type || 'image/jpeg');
      const data = await mediaRequest('POST', `/api/media?shop=${encodeURIComponent(shop)}&item=${encodeURIComponent(itemId)}&kind=${kind}`, blob, type);
      if (data) toast(kind === 'photo' ? 'Foto guardada' : 'Vídeo guardado');
    } catch (error) { toast(`No se pudo subir: ${error.message}`, true); }
    mediaBusy = '';
    if (mediaEditingId === itemId) openMediaEditor(itemId);
  }

  async function mediaActions(button) {
    const action = button.dataset.action;
    if (action === 'media-edit') { openMediaEditor(button.dataset.menuId); return true; }
    if (action === 'media-close') { mediaEditingId = null; clearTimeout(mediaPollTimer); closeModal(); return true; }
    if (action === 'media-remove' && mediaEditingId) {
      const id = mediaEditingId, kind = button.dataset.kind;
      if (!confirm(kind === 'photo' ? '¿Quitar la foto de este plato?' : '¿Quitar el vídeo de este plato?')) return true;
      const data = await mediaRequest('DELETE', `/api/media?shop=${encodeURIComponent(shop)}&item=${encodeURIComponent(id)}&kind=${kind}`);
      if (data) toast('Eliminado');
      openMediaEditor(id); return true;
    }
    if (action === 'media-ai' && mediaEditingId) {
      const id = mediaEditingId;
      mediaBusy = 'Enviando la foto al generador de vídeo…'; openMediaEditor(id);
      const data = await mediaRequest('POST', `/api/ai/video?shop=${encodeURIComponent(shop)}&item=${encodeURIComponent(id)}`);
      mediaBusy = '';
      if (data?.job) toast('Generando vídeo con IA');
      openMediaEditor(id); return true;
    }
    if (action === 'reels-open') { openReels(button.dataset.itemId); return true; }
    if (action === 'reels-close') { closeReels(); return true; }
    if (action === 'reels-sound') { reelsMuted = !reelsMuted; $$('#reelsRoot video').forEach(v => { v.muted = reelsMuted; }); button.textContent = reelsMuted ? '🔇' : '🔊'; return true; }
    if (action === 'reels-cart') { closeReels(); openCart(); return true; }
    if (action === 'reels-options') {
      const id = button.dataset.itemId, cat = state.menu.find(c => (c.items || []).some(i => i.id === id));
      closeReels(); if (cat) { activeCategory = cat.id; render(); }
      setTimeout(() => document.querySelector(`[data-add-item="${CSS.escape(id)}"]`)?.closest('.menu-item')?.scrollIntoView({ behavior:'smooth', block:'center' }), 50);
      return true;
    }
    return false;
  }

  function reelsCartLabel() {
    const count = cart.reduce((sum, line) => sum + line.qty, 0);
    return count ? `🛒 ${count} · ${money(cartTotal())}` : '🛒 Pedido';
  }
  function openReels(startId) {
    const items = reelItems();
    if (!items.length) return;
    let root = $('#reelsRoot');
    if (!root) { root = document.createElement('div'); root.id = 'reelsRoot'; document.body.append(root); }
    const canOrder = customerMode && !staffTableMode;
    root.innerHTML = `<div class="reels" role="dialog" aria-modal="true" aria-label="Carta en vídeo">
      <div class="reels-top"><button class="reels-btn" data-action="reels-close" aria-label="Cerrar">×</button><span class="reels-title">Carta en vídeo</span><span class="reels-top-right"><button class="reels-btn" data-action="reels-sound" aria-label="Sonido">${reelsMuted ? '🔇' : '🔊'}</button>${canOrder ? `<button class="reels-btn reels-cart" data-action="reels-cart">${reelsCartLabel()}</button>` : ''}</span></div>
      <div class="reels-track">${items.map(({ item, cat }) => {
        const needsOptions = item.kind === 'package' && (item.courses || []).some(course => course.required !== false);
        const media = mediaUrlOk(item.video)
          ? `<video src="${esc(item.video)}" ${mediaUrlOk(item.photo) ? `poster="${esc(item.photo)}"` : ''} muted loop playsinline preload="metadata"></video>`
          : `<img src="${esc(item.photo)}" alt="" loading="lazy" decoding="async">`;
        const allergens = menuAllergenInfo(item.id);
        return `<article class="reel" data-reel-id="${esc(item.id)}">${media}<div class="reel-info"><span class="reel-cat">${esc(cat.icon || '🍴')} ${esc(cat.name)}</span><h2>${esc(item.name)}</h2>${item.description ? `<p>${esc(item.description)}</p>` : ''}<div class="reel-allergens">${renderAllergenBadges(allergens)}</div><div class="reel-foot"><strong class="reel-price">${money(item.price)}</strong>${canOrder ? (needsOptions ? `<button class="btn btn-primary" data-action="reels-options" data-item-id="${esc(item.id)}">Elegir opciones</button>` : `<button class="btn btn-primary" data-add-item="${esc(item.id)}">Añadir +</button>`) : ''}</div></div></article>`;
      }).join('')}</div></div>`;
    document.body.classList.add('reels-open');
    reelsObserver?.disconnect();
    reelsObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const video = entry.target.querySelector('video'); if (!video) continue;
        if (entry.isIntersecting && entry.intersectionRatio > 0.6) { video.muted = reelsMuted; video.play().catch(() => {}); }
        else video.pause();
      }
    }, { root: $('.reels-track', root), threshold: [0, 0.6, 1] });
    $$('.reel', root).forEach(el => reelsObserver.observe(el));
    const start = startId && root.querySelector(`[data-reel-id="${CSS.escape(startId)}"]`);
    if (start) start.scrollIntoView({ block:'start' });
  }
  function closeReels() {
    reelsObserver?.disconnect(); reelsObserver = null;
    const root = $('#reelsRoot'); if (root) { $$('video', root).forEach(v => v.pause()); root.innerHTML = ''; }
    document.body.classList.remove('reels-open');
  }
  function refreshReelsCart() { const btn = $('#reelsRoot .reels-cart'); if (btn) btn.textContent = reelsCartLabel(); }

  document.addEventListener('change', event => {
    const input = event.target.closest('[data-media-upload]');
    if (!input || !mediaEditingId) return;
    uploadMenuMedia(mediaEditingId, input.dataset.mediaUpload, input.files?.[0]);
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && $('#reelsRoot .reels')) closeReels(); });

  // ── Compras y márgenes ────────────────────────────────────────────────────
  // Margen por plato, alertas de precio, proveedores, pedidos, recepción con albarán
  // y el asistente de WhatsApp. La lógica de servidor está en src/purchasing.js y src/assistant.js.
  let receiving = null; // { orderId, rows, extras, claim, noteNumber, reading }
  let assistantLog = [];
  const STATUS_LABEL = { draft:'Borrador', sent:'Enviado', received:'Recibido', partial:'Recibido con incidencias', cancelled:'Cancelado' };
  const pct = n => n === null || n === undefined ? '—' : `${String(n).replace('.', ',')} %`;

  // Unidades compatibles y rendimiento: mismo criterio que src/purchasing.js.
  const UNIT_ALIAS = { kg:'kg', kilo:'kg', kilos:'kg', kilogramo:'kg', kilogramos:'kg', g:'g', gr:'g', gramo:'g', gramos:'g', l:'l', lt:'l', litro:'l', litros:'l', ml:'ml', mililitro:'ml', mililitros:'ml', cl:'cl', u:'u', ud:'u', uds:'u', unidad:'u', unidades:'u', 'ud.':'u', 'uds.':'u', pieza:'u', piezas:'u', botella:'u', botellas:'u', caja:'caja', cajas:'caja' };
  const UNIT_BASE = { kg:['g', 1000], g:['g', 1], l:['ml', 1000], cl:['ml', 10], ml:['ml', 1], u:['u', 1] };
  const normUnit = u => { const k = String(u || '').trim().toLowerCase(); return UNIT_ALIAS[k] || k; };
  function convertQty(qty, from, to) { const a = normUnit(from), b = normUnit(to); if (a === b) return Number(qty) || 0; const x = UNIT_BASE[a], y = UNIT_BASE[b]; if (!x || !y || x[0] !== y[0]) return null; return (Number(qty) || 0) * x[1] / y[1]; }
  const yieldFactor = item => { const y = Number(item?.yieldPct); return y > 0 && y < 100 ? 100 / y : 1; };
  const unitCostOf = item => Number(item?.unitCost ?? item?.costPerUnit ?? 0) || 0;
  function lineCostClient(line, inventory = state.inventory) { const item = inventory.find(i => i.id === line.inventoryId); if (!item) return null; const base = item.costUnit || item.unit || 'g'; const q = convertQty(line.quantity, line.unit || base, base); if (q === null) { const ml = convertQty(line.quantity, line.unit, 'ml'); return ml !== null && Number(item.totalMl) > 0 && normUnit(base) === 'u' ? ml / Number(item.totalMl) * unitCostOf(item) : null; } return q * unitCostOf(item) * yieldFactor(item); }
  function itemValue(item) { const base = item.costUnit || item.unit, q = convertQty(item.quantity, item.unit || base, base); return q === null ? 0 : q * unitCostOf(item); }
  const suggestedPrice = (cost, target, vat) => cost > 0 && target > 0 ? Math.ceil(cost / (target / 100) * (1 + vat / 100) * 10 - 1e-9) / 10 : null;
  const KLASS = { estrella:['⭐ Estrella', 'is-clear'], caballo:['🐴 Caballo', 'is-pending'], puzzle:['🧩 Puzzle', 'is-pending'], perro:['🐶 Perro', 'buy-bad'] };
  const WASTE_REASONS = ['Caducado', 'Estropeado', 'Error de cocina', 'Devolución de cliente', 'Rotura', 'Consumo personal', 'Otro'];

  // Datos calculados en el servidor: recomendaciones de Zina, ingeniería de menú y compras del mes.
  let backoffice = null, backofficeAt = 0, backofficeLoading = false, zinaAnalysis = null, aiConfig = null;
  async function loadBackoffice(force = false) {
    if (backofficeLoading || (!force && Date.now() - backofficeAt < 4000)) return;
    backofficeLoading = true; backofficeAt = Date.now();
    try {
      const res = await fetch(`/api/backoffice?shop=${encodeURIComponent(shop)}`, { headers:{ accept:'application/json' } });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json(); const changed = JSON.stringify(data) !== JSON.stringify(backoffice); backoffice = data;
      if (changed && !$('#modalRoot')?.innerHTML && ['purchasing', 'inventory'].includes(view)) renderRemote();
    } catch (_) { /* sin conexión: la pantalla sigue con lo calculado en el dispositivo */ }
    backofficeLoading = false;
  }

  function dishMarginsClient() {
    const target = Number(state.settings?.targetFoodCostPct ?? 30);
    const vatDefault = Number(state.fiscal?.defaultVatRate ?? 10);
    const eng = Object.fromEntries((backoffice?.engineering?.rows || []).map(r => [r.id, r]));
    const rows = [];
    for (const cat of state.menu) for (const item of cat.items || []) {
      const recipe = (state.recipes || []).find(r => r.menuItemId === item.id);
      const price = Number(item.price) || 0;
      if (!recipe) { rows.push({ item, cat, price, status:'sin-receta' }); continue; }
      const missing = (recipe.ingredients || []).filter(l => { const inv = state.inventory.find(i => i.id === l.inventoryId); return !inv || !(unitCostOf(inv) > 0) || lineCostClient(l) === null; }).map(l => state.inventory.find(i => i.id === l.inventoryId)?.name || l.inventoryId);
      const cost = recipeCost(recipe) / Math.max(1, Number(recipe.servings) || 1);
      const vat = Number(item.vatRate ?? vatDefault);
      const net = price / (1 + vat / 100);
      const fc = net > 0 ? Math.round(cost / net * 1000) / 10 : null;
      rows.push({ item, cat, recipe, price, net, cost, margin:net - cost, fc, missing, vat, suggested: missing.length ? null : suggestedPrice(cost, target, vat), sold:eng[item.id]?.sold, klass:eng[item.id]?.klass,
        status: missing.length ? 'faltan-costes' : fc > target ? 'alto' : 'ok' });
    }
    return { target, rows };
  }
  function reorderClient() {
    const groups = {};
    for (const item of state.inventory || []) {
      const qty = Number(item.quantity) || 0, daily = (Number(item.avgWeeklyUse) || 0) / 7, min = Number(item.minStock) || 0;
      const suggested = Math.max(daily > 0 ? Math.ceil(daily * (Number(item.deliveryDays ?? 7) + Number(item.alertDays ?? 2)) - qty) : 0, min > 0 && qty <= min ? Math.ceil(min * 2 - qty) : 0);
      if (suggested > 0) (groups[item.supplier || 'Sin proveedor'] ||= []).push({ inventoryId:item.id, name:item.name, qty:suggested, unit:item.unit || 'unidades', unitPrice:Number(item.costPerUnit) || 0, stock:qty });
    }
    return Object.entries(groups).map(([supplier, lines]) => ({ supplier, lines }));
  }
  const supplierByName = name => (state.suppliers || []).find(s => s.name.toLowerCase() === String(name || '').toLowerCase());
  const shopName = () => state.fiscal?.tradeName || state.fiscal?.name || '';
  const fmtQty = n => String(Math.round((Number(n) || 0) * 100) / 100).replace('.', ',');
  const fmtLongDate = iso => { if (!iso) return ''; const d = new Date(String(iso).slice(0, 10) + 'T12:00:00Z'); return isNaN(d) ? String(iso) : d.toLocaleDateString('es-ES', { weekday:'long', day:'numeric', month:'long', timeZone:'UTC' }); };
  // Mismo texto que orderMessage() de src/purchasing.js. Lo envía el usuario desde su WhatsApp o su correo.
  function orderText(order) {
    const sup = supplierByName(order.supplier), shopLabel = shopName();
    const hello = sup?.contact ? `Hola ${sup.contact.split(' ')[0]}` : `Hola${order.supplier ? ' ' + order.supplier : ''}`;
    return `${hello}, os hacemos el siguiente pedido${shopLabel ? ' para ' + shopLabel : ''}:\n\n${order.lines.map(l => `• ${fmtQty(l.qty)} ${l.unit} de ${l.name}`).join('\n')}${order.deliveryDate ? `\n\nEntrega: ${fmtLongDate(order.deliveryDate)}` : ''}${order.note ? `\n\n${order.note}` : ''}\n\n¿Nos confirmáis, por favor? Gracias.`;
  }
  const orderSubject = order => `Pedido${shopName() ? ' de ' + shopName() : ''}${order.deliveryDate ? ' para el ' + fmtLongDate(order.deliveryDate) : ''}`;
  // Sin número guardado, wa.me deja elegir el contacto en el propio WhatsApp.
  const waLink = (phone, text) => `https://wa.me/${String(phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
  const mailLink = (email, subject, text) => `mailto:${encodeURIComponent(email || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;

  function renderZinaPanel() {
    const recs = backoffice?.recommendations;
    const prio = { 1:['Urgente', 'buy-bad'], 2:['Importante', 'is-pending'], 3:['Para saber', 'is-clear'] };
    const body = !backoffice ? '<div class="empty-state">Cargando recomendaciones… (necesita conexión)</div>'
      : !recs.length ? '<div class="empty-state">Todo en orden. Cuando haya recetas, costes y ventas, Zina te dirá qué subir, qué pedir y qué promocionar.</div>'
      : recs.slice(0, 8).map(r => `<div class="supplier-demo zina-rec"><div><strong>${esc(r.title)}</strong><small>${esc(r.detail)}</small><small class="mod-label">${esc(r.area)}${r.impact > 0 ? ` · ${money(r.impact)} en juego` : ''}</small></div><div class="supplier-meta"><span class="allergen-status ${prio[r.priority][1]}">${prio[r.priority][0]}</span>${r.action?.type === 'recipe' ? ((state.recipes || []).some(x => x.menuItemId === r.action.menuItemId) ? `<button class="btn btn-small" data-action="buy-escandallo" data-menu-id="${esc(r.action.menuItemId)}">Ver escandallo</button>` : `<button class="btn btn-small" data-action="recipe-edit" data-menu-id="${esc(r.action.menuItemId)}">Crear receta</button>`) : r.action?.type === 'order' ? `<button class="btn btn-small btn-primary" data-action="buy-order-for" data-supplier="${esc(r.action.supplier)}">Preparar pedido</button>` : ''}</div></div>`).join('') + (recs.length > 8 ? `<small class="mod-label">Y ${recs.length - 8} más. Pregúntale a Zina por WhatsApp: «¿qué me recomiendas?».</small>` : '');
    return `<section class="panel management-section zina-panel"><div class="management-head"><div><h2>✦ Zina recomienda</h2><p class="panel-intro">Calculado con tus recetas, albaranes, mermas, recuentos y ventas. Ordenado por lo que más dinero mueve.</p></div><button class="btn btn-small" data-action="buy-zina-analysis">${zinaAnalysis === '…' ? 'Pensando…' : 'Pedir análisis a Zina'}</button></div>
      ${zinaAnalysis && zinaAnalysis !== '…' ? `<div class="inline-note" style="white-space:pre-wrap">${esc(zinaAnalysis)}</div>` : ''}${body}</section>`;
  }

  function renderPurchasing() {
    loadBackoffice();
    const { target, rows } = dishMarginsClient();
    const costed = rows.filter(r => r.status === 'ok' || r.status === 'alto');
    const avgFc = costed.length ? Math.round(costed.reduce((s, r) => s + r.fc, 0) / costed.length * 10) / 10 : null;
    const alerts = state.priceAlerts || [];
    const orders = state.purchaseOrders || [];
    const open = orders.filter(o => ['draft', 'sent'].includes(o.status));
    const suggestions = reorderClient();
    const suppliers = state.suppliers || [];
    const knownNames = [...new Set([...suppliers.map(s => s.name), ...state.inventory.map(i => i.supplier).filter(Boolean)])];
    const notes = state.deliveryNotes || [];
    const monthKey = new Date().toISOString().slice(0, 7);
    const monthNotes = notes.filter(n => String(n.date).slice(0, 7) === monthKey);
    const bySupplier = {}; monthNotes.forEach(n => { bySupplier[n.supplier || 'Sin proveedor'] = (bySupplier[n.supplier || 'Sin proveedor'] || 0) + Number(n.total || 0); });
    const statusCell = r => r.status === 'sin-receta' ? '<span class="allergen-status is-pending">Sin receta</span>' : r.status === 'faltan-costes' ? `<span class="allergen-status is-pending" title="${esc(r.missing.join(', '))}">Faltan costes</span>` : r.status === 'alto' ? '<span class="allergen-status buy-bad">Por encima del objetivo</span>' : '<span class="allergen-status is-clear">OK</span>';
    $('#main').innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Edición Owner · Compras</div><h1 class="page-title">Compras y márgenes</h1><p class="page-subtitle">Margen real de cada plato, albaranes, pedidos a proveedores por WhatsApp o correo, y lo que Zina te recomienda.</p></div><div class="head-actions"><button class="btn" data-view="inventory">Inventario</button><button class="btn btn-primary" data-action="buy-note-new">📷 Registrar albarán</button></div></div>
      <div class="summary-strip">
        <div class="summary-card"><div><span>Food cost medio</span><strong>${pct(avgFc)}</strong></div><div class="summary-icon">%</div></div>
        <div class="summary-card"><div><span>Platos por encima del ${target} %</span><strong>${rows.filter(r => r.status === 'alto').length}</strong></div><div class="summary-icon">!</div></div>
        <div class="summary-card"><div><span>Compras del mes</span><strong>${money(monthNotes.reduce((s, n) => s + Number(n.total || 0), 0))}</strong></div><div class="summary-icon">€</div></div>
        <div class="summary-card"><div><span>Pedidos abiertos</span><strong>${open.length}</strong></div><div class="summary-icon">▤</div></div>
      </div>
      ${renderZinaPanel()}
      <section class="panel management-section"><div class="management-head"><div><h2>Margen por plato</h2><p class="panel-intro">Coste del escandallo con el último precio de compra y el rendimiento de cada ingrediente, sobre el precio sin IVA. «Clase» cruza lo que se vende (30 días) con lo que deja: ⭐ estrella, 🐴 se vende mucho pero deja poco, 🧩 deja mucho pero se vende poco, 🐶 ni una cosa ni otra.</p></div><div class="form-row" style="align-items:end"><div class="form-field"><label>Objetivo food cost (%)</label><input id="targetFoodCost" type="number" min="5" max="90" value="${target}" style="width:90px"></div><button class="btn btn-small" data-action="buy-target-save">Guardar</button></div></div>
        <div class="management-table-wrap"><table class="management-table"><thead><tr><th>Plato</th><th>PVP</th><th>Coste</th><th>Margen</th><th>Food cost</th><th>PVP sugerido</th><th>Vendidos 30 d</th><th>Clase</th><th>Estado</th><th></th></tr></thead><tbody>
        ${rows.map(r => `<tr><td><strong>${esc(r.item.name)}</strong><br><small class="mod-label">${esc(r.cat.name)}</small></td><td>${money(r.price)}</td><td>${r.cost !== undefined ? money(r.cost) : '—'}</td><td>${r.margin !== undefined ? money(r.margin) : '—'}</td><td>${pct(r.fc)}</td><td>${r.suggested ? `<span class="${r.suggested > r.price ? 'buy-bad-text' : ''}">${money(r.suggested)}</span>` : '—'}</td><td>${r.sold ?? '—'}</td><td>${r.klass ? `<span class="allergen-status ${KLASS[r.klass][1]}">${KLASS[r.klass][0]}</span>` : '—'}</td><td>${statusCell(r)}</td><td class="row-actions">${r.recipe ? `<button class="btn btn-small" data-action="buy-escandallo" data-menu-id="${esc(r.item.id)}">Escandallo</button>` : ''}<button class="btn btn-small" data-action="recipe-edit" data-menu-id="${esc(r.item.id)}">${r.status === 'sin-receta' ? 'Crear receta' : 'Receta'}</button></td></tr>`).join('')}
        </tbody></table></div></section>
      <div class="management-grid">
        <section class="panel"><div class="management-head"><div><h2>Pedidos sugeridos</h2><p class="panel-intro">Según stock mínimo, consumo semanal y plazo de entrega (configúralos en Inventario e Informes).</p></div></div>
          ${suggestions.length ? suggestions.map((g, i) => `<div class="supplier-demo"><div><strong>${esc(g.supplier)}</strong><small>${g.lines.map(l => `${fmtQty(l.qty)} ${esc(l.unit)} ${esc(l.name)}`).join(' · ')}</small></div><div class="supplier-meta"><button class="btn btn-small btn-primary" data-action="buy-order-suggested" data-index="${i}">Crear pedido</button></div></div>`).join('') : '<div class="empty-state">Nada por pedir ahora mismo.</div>'}
          <button class="btn btn-small" data-action="buy-order-new" style="margin-top:10px">＋ Pedido manual</button>
        </section>
        <section class="panel"><div class="management-head"><div><h2>Subidas de precio</h2><p class="panel-intro">Cuando un ingrediente sube un 3 % o más (al editarlo o al registrar un albarán).</p></div></div>
          ${alerts.length ? alerts.slice(0, 20).map(a => { const dishes = (state.recipes || []).filter(r => (r.ingredients || []).some(l => l.inventoryId === a.inventoryId)).map(r => findMenuItem(r.menuItemId)?.name).filter(Boolean); return `<div class="supplier-demo"><div><strong>${esc(a.name)} +${String(a.pct).replace('.', ',')} %</strong><small>${money(a.oldCost)} → ${money(a.newCost)} /${esc(a.unit)} · ${esc(a.source || '')} · ${new Date(a.at).toLocaleDateString('es-ES')}</small><small>${dishes.length ? 'Afecta a: ' + esc(dishes.join(', ')) : 'No se usa en ninguna receta'}</small></div><div class="supplier-meta"><button class="btn btn-small" data-action="buy-alert-dismiss" data-id="${esc(a.id)}">Visto</button></div></div>`; }).join('') : '<div class="empty-state">Sin subidas de precio registradas.</div>'}
        </section>
      </div>
      <section class="panel management-section"><div class="management-head"><div><h2>Pedidos a proveedores</h2><p class="panel-intro">Kouzina Hub escribe el mensaje; tú lo mandas desde tu WhatsApp o tu correo. Al llegar, recíbelo con una foto del albarán.</p></div></div>
        ${orders.length ? orders.slice(0, 30).map(o => { const sup = supplierByName(o.supplier); const below = sup?.minOrder > 0 && o.total < sup.minOrder; return `<div class="supplier-demo buy-order"><div><strong>${esc(o.supplier || 'Sin proveedor')} · ${money(o.total)}</strong><small>${esc(STATUS_LABEL[o.status] || o.status)} · ${new Date(o.createdAt).toLocaleDateString('es-ES')}${o.sentVia ? ' · enviado por ' + esc(o.sentVia === 'email' ? 'correo' : o.sentVia) : ''}${o.source === 'assistant' ? ' · creado por Zina' : ''}</small><small>${o.lines.map(l => `${fmtQty(l.qty)} ${esc(l.unit)} ${esc(l.name)}`).join(' · ')}</small>${below && ['draft', 'sent'].includes(o.status) ? `<small class="buy-bad-text">No llega al pedido mínimo de ${money(sup.minOrder)}</small>` : ''}${(o.incidents || []).length ? `<small class="buy-bad-text">⚠️ ${esc(o.incidents.join(' · '))}</small>` : ''}</div><div class="row-actions">
          ${['draft', 'sent'].includes(o.status) ? `<a class="btn btn-small" target="_blank" rel="noopener" href="${esc(waLink(sup?.phone, orderText(o)))}" data-sent-order="${esc(o.id)}" data-via="whatsapp" title="${sup?.phone ? 'Abre WhatsApp con el mensaje escrito' : 'Sin número guardado: elegirás el contacto en WhatsApp'}">WhatsApp</a><a class="btn btn-small" href="${esc(mailLink(sup?.email, orderSubject(o), orderText(o)))}" data-sent-order="${esc(o.id)}" data-via="email">Correo</a><button class="btn btn-small" data-action="buy-copy" data-id="${esc(o.id)}">Copiar texto</button>${o.status === 'draft' ? `<button class="btn btn-small" data-action="buy-mark-sent" data-id="${esc(o.id)}">Marcar enviado</button>` : ''}<button class="btn btn-small btn-primary" data-action="buy-receive" data-id="${esc(o.id)}">Recibir</button><button class="btn btn-small" data-action="buy-cancel" data-id="${esc(o.id)}">Cancelar</button>` : `<button class="btn btn-small" data-action="buy-repeat" data-id="${esc(o.id)}">Repetir</button>`}
          ${o.status === 'partial' ? `<a class="btn btn-small" target="_blank" rel="noopener" href="${esc(waLink(sup?.phone, o.claim || ('Hola ' + o.supplier + ', en el último pedido hemos encontrado estas diferencias:\n' + (o.incidents || []).map(t => '• ' + t).join('\n'))))}">Reclamar</a>` : ''}
        </div></div>`; }).join('') : '<div class="empty-state">Todavía no hay pedidos.</div>'}
      </section>
      <section class="panel management-section"><div class="management-head"><div><h2>Albaranes</h2><p class="panel-intro">Cada albarán suma existencias y actualiza el coste de los ingredientes (y con él, el margen de los platos). Los que llegan sin pedido se registran con «Registrar albarán».</p></div><button class="btn btn-small btn-primary" data-action="buy-note-new">📷 Registrar albarán</button></div>
        ${Object.keys(bySupplier).length ? `<div class="form-row" style="flex-wrap:wrap;gap:8px">${Object.entries(bySupplier).sort((a, b) => b[1] - a[1]).map(([n, v]) => `<span class="allergen-status is-clear">${esc(n)}: ${money(v)} este mes</span>`).join('')}</div>` : ''}
        ${notes.length ? notes.slice(0, 15).map(n => `<div class="supplier-demo"><div><strong>${esc(n.supplier || 'Sin proveedor')}${n.number ? ' · nº ' + esc(n.number) : ''} · ${money(n.total)}</strong><small>${esc(n.date)}${n.orderId ? ' · de un pedido' : ' · sin pedido'}${n.source === 'foto' ? ' · leído de la foto' : ''}${n.declaredTotal && Math.abs(n.declaredTotal - n.total) > 0.05 ? ` · <span class="buy-bad-text">el albarán dice ${money(n.declaredTotal)}</span>` : ''}</small><small>${(n.lines || []).map(l => `${fmtQty(l.qty)} ${esc(l.unit)} ${esc(l.name)}${l.unitPrice ? ' a ' + money(l.unitPrice) : ''}`).join(' · ')}</small>${(n.incidents || []).length ? `<small class="buy-bad-text">⚠️ ${esc(n.incidents.join(' · '))}</small>` : ''}</div></div>`).join('') : '<div class="empty-state">Todavía no hay albaranes.</div>'}
      </section>
      <section class="panel management-section"><div class="management-head"><div><h2>Proveedores</h2><p class="panel-intro">El WhatsApp y el correo se usan para enviar pedidos y reclamaciones. Los días de pedido (L, M, X, J, V, S, D) y el pedido mínimo los usa Zina para avisarte.</p></div></div>
          <div class="management-table-wrap"><table class="management-table" style="min-width:760px"><thead><tr><th>Nombre</th><th>Contacto</th><th>WhatsApp</th><th>Correo</th><th>Días de pedido</th><th>Mínimo €</th></tr></thead><tbody>
          ${[...knownNames.map(n => supplierByName(n) || { name:n }), { name:'' }].map((s, i) => `<tr data-supplier-row="${i}"><td><input data-sup="name" value="${esc(s.name)}" placeholder="Nuevo proveedor"></td><td><input data-sup="contact" value="${esc(s.contact || '')}" placeholder="Ana" style="width:100px"></td><td><input data-sup="phone" value="${esc(s.phone || '')}" placeholder="34600111222" inputmode="tel" style="width:130px"></td><td><input data-sup="email" value="${esc(s.email || '')}" placeholder="pedidos@proveedor.es" inputmode="email"></td><td><input data-sup="orderDays" value="${esc(s.orderDays || '')}" placeholder="L, X, V" style="width:80px"></td><td><input data-sup="minOrder" inputmode="decimal" autocomplete="off" value="${numberText(s.minOrder || '')}" style="width:70px"></td></tr>`).join('')}
          </tbody></table></div><button class="btn btn-small btn-primary" data-action="buy-suppliers-save" style="margin-top:10px">Guardar proveedores</button>
      </section>
      <div class="management-grid">
        <section class="panel" style="grid-column:1/-1"><div class="management-head"><div><h2>Zina · tu asistente por WhatsApp</h2><p class="panel-intro">Pregúntale por ventas, márgenes, stock, qué te recomienda o pídele que prepare un pedido. Solo responde a estos números.</p></div></div>
          <div class="form-field"><label>Números autorizados (con prefijo, separados por coma)</label><input id="assistantPhones" value="${esc((state.settings?.assistantPhones || []).join(', '))}" placeholder="34600111222, 34600333444"></div>
          <button class="btn btn-small" data-action="buy-phones-save">Guardar números</button>
          <div class="assistant-test">${assistantLog.map(m => `<div class="assistant-msg ${m.me ? 'is-me' : ''}">${esc(m.text)}</div>`).join('') || '<div class="mod-label">Pruébalo aquí: «¿qué me recomiendas esta semana?», «¿qué plato tiene peor margen?», «prepara el pedido de la frutería».</div>'}</div>
          <div class="form-row"><input id="assistantInput" placeholder="Escribe como si fuera WhatsApp…" style="flex:1"><button class="btn btn-primary btn-small" data-action="buy-assistant-send">Enviar</button></div>
        </section>
      </div>`;
  }

  function openEscandallo(menuItemId) {
    const item = findMenuItem(menuItemId), recipe = (state.recipes || []).find(r => r.menuItemId === menuItemId); if (!item || !recipe) return;
    const row = dishMarginsClient().rows.find(r => r.item.id === menuItemId);
    const servings = Math.max(1, Number(recipe.servings) || 1);
    const lines = (recipe.ingredients || []).map(l => { const inv = state.inventory.find(i => i.id === l.inventoryId); const c = lineCostClient(l); return { name:inv?.name || l.inventoryId, qty:l.quantity, unit:l.unit, yieldPct:Number(inv?.yieldPct) || 100, unitCost:inv ? `${money(unitCostOf(inv))}/${esc(inv.costUnit || inv.unit || '')}` : '—', cost:c === null ? null : c / servings }; });
    const total = lines.reduce((s, l) => s + (l.cost || 0), 0);
    showModal(`<div class="modal-head"><div><h2>Escandallo · ${esc(item.name)}</h2><p>${servings > 1 ? `Receta para ${servings} raciones; costes por ración.` : 'Coste por ración.'} Precios del último albarán.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="management-table-wrap"><table class="management-table"><thead><tr><th>Ingrediente</th><th>Cantidad</th><th>Precio compra</th><th>Rendimiento</th><th>Coste</th><th>% del coste</th></tr></thead><tbody>
      ${lines.sort((a, b) => (b.cost || 0) - (a.cost || 0)).map(l => `<tr><td>${esc(l.name)}</td><td>${fmtQty(l.qty)} ${esc(l.unit)}</td><td>${l.unitCost}</td><td>${l.yieldPct} %</td><td>${l.cost === null ? '<span class="buy-bad-text">sin coste</span>' : money(l.cost)}</td><td>${l.cost && total ? pct(Math.round(l.cost / total * 1000) / 10) : '—'}</td></tr>`).join('')}
      <tr><td><strong>Total</strong></td><td></td><td></td><td></td><td><strong>${money(total)}</strong></td><td></td></tr></tbody></table></div>
      <div class="summary-strip"><div class="summary-card"><div><span>PVP (con IVA)</span><strong>${money(row?.price)}</strong></div></div><div class="summary-card"><div><span>Margen por ración</span><strong>${money(row?.margin)}</strong></div></div><div class="summary-card"><div><span>Food cost</span><strong>${pct(row?.fc)}</strong></div></div><div class="summary-card"><div><span>PVP para el ${row ? dishMarginsClient().target : 30} %</span><strong>${row?.suggested ? money(row.suggested) : '—'}</strong></div></div></div>
      <div class="modal-actions"><button class="btn" data-action="close-modal">Cerrar</button><button class="btn btn-primary" data-action="recipe-edit" data-menu-id="${esc(menuItemId)}">Editar receta</button></div>`, true);
  }

  // ── Albarán sin pedido ──
  let noteDraft = null; // { supplier, number, date, lines:[{inventoryId,name,qty,unit,unitPrice,newItem}], reading, fromPhoto, declaredTotal }
  function openNoteEditor() {
    const d = noteDraft;
    const names = [...new Set([...(state.suppliers || []).map(s => s.name), ...state.inventory.map(i => i.supplier).filter(Boolean)])];
    const opts = sel => `<option value="">— Elegir producto —</option><option value="__new" ${sel === '__new' ? 'selected' : ''}>＋ Producto nuevo</option>${state.inventory.map(inv => `<option value="${esc(inv.id)}" ${inv.id === sel ? 'selected' : ''}>${esc(inv.name)} (${esc(inv.unit || '')})</option>`).join('')}`;
    const total = d.lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unitPrice) || 0), 0);
    showModal(`<div class="modal-head"><div><h2>Registrar albarán</h2><p>Hazle una foto y la IA lo transcribe; revisa cada línea y asígnala a un producto del inventario antes de guardar.</p></div><button class="icon-close" data-action="buy-note-close">×</button></div>
      <div class="form-row"><label class="upload-card" style="min-height:70px">📷 <strong>${d.fromPhoto ? 'Repetir foto' : 'Foto del albarán'}</strong><small>Se lee con IA · necesita conexión</small><input type="file" accept="image/*" capture="environment" data-note-upload hidden></label>
        <div class="form-field"><label>Proveedor</label><input id="noteSupplier" list="noteSupplierList" value="${esc(d.supplier)}"><datalist id="noteSupplierList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist></div>
        <div class="form-field"><label>Nº de albarán</label><input id="noteNumber" value="${esc(d.number)}" style="width:110px"></div><div class="form-field"><label>Fecha</label><input id="noteDate" type="date" value="${esc(d.date)}"></div></div>
      ${d.reading ? '<div class="inline-note">⏳ <span>Leyendo el albarán…</span></div>' : ''}
      <div class="management-table-wrap"><table class="management-table"><thead><tr><th>En el albarán</th><th>Producto del inventario</th><th>Cantidad</th><th>Unidad</th><th>€/ud. sin IVA</th><th></th></tr></thead><tbody id="noteLines">
      ${d.lines.map((l, i) => `<tr data-note-line="${i}"><td><input data-nl="name" value="${esc(l.name)}" placeholder="Nombre en el albarán" style="width:140px"></td><td><select data-nl="inventoryId" style="max-width:160px">${opts(l.newItem ? '__new' : l.inventoryId)}</select></td><td><input data-nl="qty" inputmode="decimal" autocomplete="off" value="${numberText(l.qty || '')}" style="width:70px"></td><td><input data-nl="unit" value="${esc(l.unit || '')}" style="width:60px"></td><td><input data-nl="unitPrice" inputmode="decimal" autocomplete="off" value="${numberText(l.unitPrice || '')}" style="width:80px"></td><td><button class="btn btn-small" data-action="buy-note-line-remove" data-i="${i}">✕</button></td></tr>`).join('')}
      </tbody></table></div>
      <button class="btn btn-small" data-action="buy-note-line-add">＋ Línea</button>
      <div class="inline-note"><span>Total calculado: <strong id="noteTotal">${money(total)}</strong>${d.declaredTotal ? ` · el albarán dice ${money(d.declaredTotal)}` : ''}</span></div>
      <label class="check-row"><input id="noteUpdateCosts" type="checkbox" checked> Actualizar el coste de los ingredientes con estos precios (recalcula márgenes y avisa de subidas)</label>
      <div class="modal-actions"><button class="btn" data-action="buy-note-close">Cancelar</button><button class="btn btn-primary" data-action="buy-note-save">Guardar albarán</button></div>`, true);
  }
  function syncNoteDraft() {
    const d = noteDraft; if (!d || !$('#noteSupplier')) return;
    d.supplier = $('#noteSupplier').value.trim(); d.number = $('#noteNumber').value.trim(); d.date = $('#noteDate').value;
    d.lines = $$('[data-note-line]').map(row => { const sel = $('[data-nl="inventoryId"]', row).value; return { name:$('[data-nl="name"]', row).value.trim(), inventoryId: sel === '__new' ? '' : sel, newItem: sel === '__new', qty:readNumber($('[data-nl="qty"]', row)), unit:$('[data-nl="unit"]', row).value.trim(), unitPrice:readNumber($('[data-nl="unitPrice"]', row)) }; });
  }
  const normName = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  function guessInventory(name) {
    const q = normName(name); if (!q) return null;
    const words = q.split(' ').filter(w => w.length > 2);
    let best = null, score = 0;
    for (const inv of state.inventory) { const n = normName(inv.name); const s = n === q ? 1 : (n.includes(q) || q.includes(n)) ? 0.85 : (() => { const w = n.split(' ').filter(x => x.length > 2); const c = words.filter(x => w.includes(x)).length; return c ? c / Math.max(words.length, w.length) : 0; })(); if (s > score) { score = s; best = inv; } }
    return score >= 0.5 ? best : null;
  }
  async function readNotePhoto(file) {
    const d = noteDraft; if (!d || !file) return;
    syncNoteDraft(); d.reading = true; openNoteEditor();
    try {
      const blob = await prepareMenuPhoto(file);
      const base64 = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result).split(',')[1]); fr.onerror = reject; fr.readAsDataURL(blob); });
      const res = await fetch(`/api/ai/albaran?shop=${encodeURIComponent(shop)}`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ image:base64, mimeType:blob.type || 'image/jpeg' }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      const r = data.result || {};
      d.fromPhoto = true; d.supplier = d.supplier || r.supplier || ''; d.number = r.number || d.number; if (/^\d{4}-\d{2}-\d{2}$/.test(r.date || '')) d.date = r.date; d.declaredTotal = r.totalAmount || null;
      d.lines = (r.lines || []).map(l => { const inv = guessInventory(l.name); return { name:l.name, inventoryId:inv?.id || '', newItem:!inv, qty:Number(l.quantity) || 0, unit:l.unit || inv?.unit || 'unidades', unitPrice:Number(l.unitPrice) || (l.total && l.quantity ? Math.round(l.total / l.quantity * 10000) / 10000 : 0) }; });
      toast(r.confidence === 'low' ? 'Leído con poca seguridad: revisa cantidades y precios.' : 'Albarán leído: revisa y guarda', r.confidence === 'low');
    } catch (e) { toast(`No se pudo leer el albarán: ${e.message}`, true); }
    d.reading = false; openNoteEditor();
  }

  // ── Inventario: mermas y recuento ──
  function openWaste(id) {
    const item = state.inventory.find(i => i.id === id); if (!item) return;
    const bottle = item.kind === 'bottle';
    showModal(`<div class="modal-head"><div><h2>Merma · ${esc(item.name)}</h2><p>Lo que se tira o no se vende. Se descuenta del stock y suma al coste de mermas.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="form-row"><div class="form-field"><label>Cantidad</label><input id="wasteQty" inputmode="decimal" autocomplete="off" autofocus></div><div class="form-field"><label>Unidad</label><input id="wasteUnit" value="${esc(bottle ? 'ml' : item.unit || '')}" style="width:90px"></div>
      <div class="form-field"><label>Motivo</label><select id="wasteReason">${WASTE_REASONS.map(r => `<option>${r}</option>`).join('')}</select></div></div>
      <div class="form-field"><label>Nota (opcional)</label><input id="wasteNote" placeholder="Ej. cámara 2 sin frío"></div>
      <small class="mod-label">Stock actual: ${bottle ? `${Number(item.remainingMl || 0)} ml` : `${fmtQty(item.quantity)} ${esc(item.unit || '')}`}${unitCostOf(item) ? ` · ${money(unitCostOf(item))}/${esc(item.costUnit || item.unit || '')}` : ''}</small>
      <div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="buy-waste-save" data-id="${esc(id)}">Registrar merma</button></div>`);
  }
  function openCount() {
    showModal(`<div class="modal-head"><div><h2>Recuento de inventario</h2><p>Cuenta lo que hay de verdad. Deja en blanco lo que no cuentes. La diferencia con el stock teórico (compras − ventas − mermas) se guarda en euros.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="management-table-wrap"><table class="management-table"><thead><tr><th>Producto</th><th>Teórico</th><th>Contado</th><th>Diferencia</th></tr></thead><tbody>
      ${state.inventory.map(i => { const bottle = i.kind === 'bottle'; const exp = bottle ? Number(i.remainingMl || 0) : Number(i.quantity || 0); return `<tr><td>${esc(i.name)}</td><td>${fmtQty(exp)} ${esc(bottle ? 'ml' : i.unit || '')}</td><td><input inputmode="decimal" autocomplete="off" data-count-id="${esc(i.id)}" data-expected="${exp}" style="width:90px"></td><td data-count-diff="${esc(i.id)}">—</td></tr>`; }).join('')}
      </tbody></table></div>
      <div class="form-field"><label>Nota</label><input id="countNote" placeholder="Ej. cierre de mes"></div>
      <div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="buy-count-save">Guardar recuento</button></div>`, true);
  }

  // ── Configuración → IA ──
  async function loadAiConfig() {
    try { const res = await fetch(`/api/ai/config?shop=${encodeURIComponent(shop)}`); aiConfig = res.ok ? await res.json() : { error:`Error ${res.status}` }; }
    catch (e) { aiConfig = { error:'Sin conexión' }; }
    if (view === 'ai') render();
  }
  function renderAiSettings() {
    if (!aiConfig) { loadAiConfig(); aiConfig = { loading:true }; }
    const c = aiConfig, providers = c.providers || {};
    const current = c.provider || 'anthropic';
    $('#main').innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Configuración</div><h1 class="page-title">Inteligencia artificial</h1><p class="page-subtitle">Zina y la lectura de albaranes, etiquetas y botellas usan la IA que elijas, con tu propia clave. Pagas directamente a ese proveedor lo que uses.</p></div></div>
      ${c.loading ? '<div class="empty-state">Cargando…</div>' : c.error ? `<div class="inline-note is-warn"><span>${esc(c.error)}</span></div>` : `
      <section class="panel management-section"><div class="management-head"><div><h2>Estado</h2></div></div>
        ${c.keySet ? `<div class="inline-note">✓ <span>Usando <strong>${esc(providers[c.provider]?.label || c.provider)}</strong> · modelo <code>${esc(c.model)}</code> · clave terminada en <code>…${esc(c.keyEnd)}</code></span></div>` : c.workersAi ? '<div class="inline-note"><span>Sin clave propia: se usa la IA de Cloudflare incluida (más limitada leyendo albaranes). Recomendado: pon una clave de Claude, OpenAI o Gemini.</span></div>' : '<div class="inline-note is-warn"><span>No hay IA configurada. Pon una clave para leer albaranes por foto y para los análisis de Zina.</span></div>'}
      </section>
      <section class="panel management-section"><div class="management-head"><div><h2>${c.keySet ? 'Cambiar' : 'Poner'} la clave</h2><p class="panel-intro">La clave se guarda solo en el servidor de tu restaurante. Nunca se envía a las tablets, a la carta ni a otros dispositivos. Al guardar se prueba con una petición mínima.</p></div></div>
        <div class="form-row"><div class="form-field"><label>Proveedor</label><select id="aiProvider">${Object.entries(providers).map(([k, p]) => `<option value="${k}" ${k === current ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></div>
        <div class="form-field"><label>Modelo</label><input id="aiModel" value="${esc(c.provider === current && c.model ? c.model : providers[current]?.defaultModel || '')}" placeholder="${esc(providers[current]?.defaultModel || '')}"></div></div>
        <div class="form-field"><label>Clave de la API</label><input id="aiKey" type="password" autocomplete="off" placeholder="${c.keySet ? 'Déjala en blanco para mantener la actual' : esc(providers[current]?.keyHint || '')}"><small class="mod-label">Consíguela en <a href="${esc(providers[current]?.keyUrl || '#')}" target="_blank" rel="noopener" id="aiKeyUrl">${esc(providers[current]?.keyUrl || '')}</a>. Recomendado: Claude o Gemini para leer albaranes escritos a mano.</small></div>
        <div class="modal-actions" style="justify-content:flex-start"><button class="btn btn-primary" data-action="buy-ai-save">Probar y guardar</button>${c.keySet ? '<button class="btn" data-action="buy-ai-clear">Quitar clave</button>' : ''}</div>
      </section>`}`;
  }

  function openOrderEditor(draft) {
    const lines = draft.lines?.length ? draft.lines : [{ inventoryId:'', name:'', qty:1, unit:'unidades', unitPrice:0 }];
    const names = [...new Set([...(state.suppliers || []).map(s => s.name), ...state.inventory.map(i => i.supplier).filter(Boolean)])];
    showModal(`<div class="modal-head"><div><h2>Pedido a proveedor</h2><p>Revisa cantidades antes de guardarlo. Se guarda como borrador.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="form-row"><div class="form-field"><label>Proveedor</label><input id="poSupplier" list="poSupplierList" value="${esc(draft.supplier || '')}"><datalist id="poSupplierList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist></div><div class="form-field"><label>Entrega</label><input id="poDelivery" type="date"></div></div>
      <div id="poLines">${lines.map((l, i) => `<div class="form-row po-line"><select data-po="inventoryId"><option value="">— Producto —</option>${state.inventory.map(inv => `<option value="${esc(inv.id)}" ${inv.id === l.inventoryId ? 'selected' : ''}>${esc(inv.name)}</option>`).join('')}</select><input data-po="qty" inputmode="decimal" autocomplete="off" value="${numberText(l.qty || '')}" placeholder="Cant." style="width:80px"><input data-po="unit" value="${esc(l.unit || 'unidades')}" style="width:90px"><input data-po="unitPrice" inputmode="decimal" autocomplete="off" value="${numberText(l.unitPrice || '')}" placeholder="€ pactado" style="width:100px"></div>`).join('')}</div>
      <button class="btn btn-small" data-action="buy-line-add">＋ Línea</button>
      <div class="form-field"><label>Nota para el proveedor</label><input id="poNote" value="${esc(draft.note || '')}" placeholder="Ej. entregar antes de las 10:00"></div>
      <div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="buy-order-save">Guardar pedido</button></div>`, true);
  }
  function readOrderLines() {
    return $$('#poLines .po-line').map(row => { const id = $('[data-po="inventoryId"]', row).value; const inv = state.inventory.find(i => i.id === id); return { inventoryId:id, name:inv?.name || '', qty:readNumber($('[data-po="qty"]', row)), unit:$('[data-po="unit"]', row).value.trim() || inv?.unit || 'unidades', unitPrice:readNumber($('[data-po="unitPrice"]', row)) }; }).filter(l => l.name && l.qty > 0);
  }

  function receiveIssues(row) {
    const issues = [];
    if (row.missing && !row.receivedQty) return ['No aparece en el albarán'];
    if (Math.abs(row.receivedQty - row.orderedQty) > row.orderedQty * 0.01) issues.push(row.receivedQty < row.orderedQty ? `Faltan ${Math.round((row.orderedQty - row.receivedQty) * 100) / 100} ${row.unit}` : `Sobran ${Math.round((row.receivedQty - row.orderedQty) * 100) / 100} ${row.unit}`);
    if (row.agreedPrice > 0 && row.notePrice > row.agreedPrice * 1.01) issues.push(`Precio ${row.notePrice} € en vez de ${row.agreedPrice} € pactado`);
    return issues;
  }
  function openReceive(orderId) {
    const order = (state.purchaseOrders || []).find(o => o.id === orderId); if (!order) return;
    if (!receiving || receiving.orderId !== orderId) receiving = { orderId, rows:order.lines.map(l => ({ inventoryId:l.inventoryId, name:l.name, unit:l.unit, orderedQty:l.qty, agreedPrice:l.unitPrice, receivedQty:l.qty, notePrice:l.unitPrice, noteName:'' })), extras:[], noteNumber:'', fromPhoto:false, reading:false };
    const r = receiving;
    r.rows.forEach(row => { row.issues = receiveIssues(row); });
    showModal(`<div class="modal-head"><div><h2>Recibir pedido · ${esc(order.supplier)}</h2><p>Haz una foto del albarán y compararemos lo pedido con lo que llega. Revisa y corrige antes de confirmar.</p></div><button class="icon-close" data-action="buy-receive-close">×</button></div>
      <div class="form-row"><label class="upload-card" style="min-height:70px">📷 <strong>${r.fromPhoto ? 'Repetir foto del albarán' : 'Foto del albarán'}</strong><small>Se lee con IA · revisa el resultado</small><input type="file" accept="image/*" capture="environment" data-albaran-upload hidden></label><div class="form-field"><label>Nº de albarán</label><input id="rcvNumber" value="${esc(r.noteNumber)}"></div></div>
      ${r.reading ? '<div class="inline-note">⏳ <span>Leyendo el albarán…</span></div>' : ''}
      <div class="management-table-wrap"><table class="management-table"><thead><tr><th>Producto</th><th>Pedido</th><th>Recibido</th><th>€ pactado</th><th>€ albarán</th><th>Diferencias</th></tr></thead><tbody>
      ${r.rows.map((row, i) => `<tr class="${row.issues.length ? 'buy-row-bad' : ''}"><td><strong>${esc(row.name)}</strong>${row.noteName && row.noteName !== row.name ? `<br><small class="mod-label">Albarán: ${esc(row.noteName)}</small>` : ''}</td><td>${row.orderedQty} ${esc(row.unit)}</td><td><input inputmode="decimal" autocomplete="off" data-rcv="receivedQty" data-i="${i}" value="${numberText(row.receivedQty)}" style="width:80px"></td><td>${row.agreedPrice ? money(row.agreedPrice) : '—'}</td><td><input inputmode="decimal" autocomplete="off" data-rcv="notePrice" data-i="${i}" value="${numberText(row.notePrice || '')}" style="width:90px"></td><td>${row.issues.length ? `<span class="buy-bad-text">${esc(row.issues.join('; '))}</span>` : '✓'}</td></tr>`).join('')}
      </tbody></table></div>
      ${r.extras.length ? `<div class="inline-note is-warn"><span><strong>En el albarán pero no en el pedido:</strong> ${esc(r.extras.map(e => `${e.name}${e.quantity ? ' (' + e.quantity + ')' : ''}`).join(', '))}</span></div>` : ''}
      <div id="rcvSummary">${receiveSummary()}</div>
      <label class="check-row"><input id="rcvUpdateCosts" type="checkbox" checked> Actualizar el coste de los ingredientes con el precio del albarán (recalcula márgenes y avisa de subidas)</label>
      <div class="modal-actions"><button class="btn" data-action="buy-receive-close">Cancelar</button><button class="btn" data-action="buy-claim-copy">Copiar reclamación</button><button class="btn btn-primary" data-action="buy-receive-confirm">Confirmar recepción</button></div>`, true);
  }
  function receiveIncidents() { const r = receiving; return [...r.rows.filter(x => x.issues?.length).map(x => `${x.name}: ${x.issues.join('; ')}`), ...r.extras.map(e => `${e.name}: no estaba en el pedido`)]; }
  function receiveSummary() {
    const n = receiveIncidents().length;
    return n ? `<div class="inline-note is-warn"><span><strong>${n} incidencia${n > 1 ? 's' : ''}.</strong> Se guardarán en el pedido y podrás reclamar al proveedor.</span></div>` : '<div class="inline-note">✓ <span>Todo cuadra con el pedido.</span></div>';
  }
  function claimText(order) {
    const r = receiving; const lines = [...r.rows.filter(x => x.issues.length).map(x => `• ${x.name}: ${x.issues.join('; ')}`), ...r.extras.map(e => `• ${e.name}: no estaba en el pedido`)];
    return `Hola ${order.supplier}, en el pedido del ${new Date(order.createdAt).toLocaleDateString('es-ES')}${r.noteNumber ? ` (albarán ${r.noteNumber})` : ''} hemos encontrado estas diferencias:\n\n${lines.join('\n')}\n\n¿Nos enviáis el abono o la reposición, por favor? Gracias.`;
  }
  async function readDeliveryNote(file) {
    const r = receiving; if (!r || !file) return;
    const order = (state.purchaseOrders || []).find(o => o.id === r.orderId);
    r.reading = true; openReceive(r.orderId);
    try {
      const blob = await prepareMenuPhoto(file);
      const base64 = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result).split(',')[1]); fr.onerror = reject; fr.readAsDataURL(blob); });
      const res = await fetch(`/api/ai/albaran?shop=${encodeURIComponent(shop)}`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ image:base64, mimeType:blob.type || 'image/jpeg', order:{ supplier:order.supplier, createdAt:order.createdAt, lines:order.lines } }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
      r.fromPhoto = true; r.noteNumber = data.result?.number || r.noteNumber;
      r.rows = data.comparison.rows.map(x => ({ ...x, missing:!x.noteName }));
      r.extras = data.comparison.extras || [];
      if (data.result?.confidence === 'low') toast('El albarán se ha leído con poca seguridad: revisa las cantidades.', true);
      else toast('Albarán leído');
    } catch (e) { toast(`No se pudo leer el albarán: ${e.message}`, true); }
    r.reading = false; openReceive(r.orderId);
  }

  async function buyActions(button) {
    const a = button.dataset.action;
    if (a === 'buy-target-save') { await commit({ type:'settings.update', patch:{ targetFoodCostPct:Number($('#targetFoodCost').value) || 30 } }); toast('Objetivo guardado'); return true; }
    if (a === 'buy-alert-dismiss') { await commit({ type:'priceAlert.dismiss', id:button.dataset.id }); return true; }
    if (a === 'buy-order-suggested') { const g = reorderClient()[Number(button.dataset.index)]; if (g) openOrderEditor({ supplier:g.supplier === 'Sin proveedor' ? '' : g.supplier, lines:g.lines }); return true; }
    if (a === 'buy-order-new') { openOrderEditor({ supplier:'', lines:[] }); return true; }
    if (a === 'buy-order-for') { const g = reorderClient().find(x => x.supplier === button.dataset.supplier); openOrderEditor({ supplier:button.dataset.supplier === 'Sin proveedor' ? '' : button.dataset.supplier, lines:g?.lines || [] }); return true; }
    if (a === 'buy-repeat') { const o = state.purchaseOrders.find(x => x.id === button.dataset.id); if (o) openOrderEditor({ supplier:o.supplier, lines:o.lines.map(l => ({ ...l, unitPrice:Number(state.inventory.find(i => i.id === l.inventoryId)?.costPerUnit) || l.unitPrice })), note:o.note }); return true; }
    if (a === 'buy-escandallo') { openEscandallo(button.dataset.menuId); return true; }
    if (a === 'buy-zina-analysis') {
      zinaAnalysis = '…'; render();
      try { const res = await fetch(`/api/ai/zina?shop=${encodeURIComponent(shop)}`, { method:'POST', headers:{ 'content-type':'application/json' }, body:'{}' }); const data = await res.json().catch(() => ({})); zinaAnalysis = res.ok ? data.analysis : `⚠️ ${data.error || 'Error ' + res.status}`; }
      catch (e) { zinaAnalysis = '⚠️ Sin conexión: el análisis de Zina necesita internet.'; }
      render(); return true;
    }
    if (a === 'buy-note-new') { noteDraft = { supplier:'', number:'', date:new Date().toISOString().slice(0, 10), lines:[{ name:'', inventoryId:'', qty:0, unit:'', unitPrice:0 }], reading:false, fromPhoto:false, declaredTotal:null }; openNoteEditor(); return true; }
    if (a === 'buy-note-close') { noteDraft = null; closeModal(); return true; }
    if (a === 'buy-note-line-add') { syncNoteDraft(); noteDraft.lines.push({ name:'', inventoryId:'', qty:0, unit:'', unitPrice:0 }); openNoteEditor(); return true; }
    if (a === 'buy-note-line-remove') { syncNoteDraft(); noteDraft.lines.splice(Number(button.dataset.i), 1); openNoteEditor(); return true; }
    if (a === 'buy-note-save') {
      syncNoteDraft(); const d = noteDraft;
      const lines = d.lines.map(l => { const inv = state.inventory.find(i => i.id === l.inventoryId); return { ...l, name:l.name || inv?.name || '', unit:l.unit || inv?.unit || 'unidades' }; }).filter(l => l.name && l.qty > 0);
      if (!d.supplier) { toast('Indica el proveedor.', true); return true; }
      if (!lines.length) { toast('Añade al menos una línea con cantidad.', true); return true; }
      const loose = lines.filter(l => !l.inventoryId && !l.newItem);
      if (loose.length) { toast(`Elige el producto del inventario para: ${loose.map(l => l.name).join(', ')}`, true); return true; }
      const res = await commit({ type:'delivery.record', note:{ id:`alb-${Date.now()}`, supplier:d.supplier, number:d.number, date:d.date, lines, fromPhoto:d.fromPhoto, declaredTotal:d.declaredTotal, updateCosts:$('#noteUpdateCosts').checked } });
      if (!res?.error) { noteDraft = null; closeModal(); toast('Albarán guardado · stock y costes actualizados'); loadBackoffice(true); } else toast(res.serverError || 'No se pudo guardar', true);
      return true;
    }
    if (a === 'buy-waste') { openWaste(button.dataset.id); return true; }
    if (a === 'buy-waste-save') {
      const qty = readNumber($('#wasteQty')); if (!qty) { toast('Indica la cantidad.', true); return true; }
      const res = await commit({ type:'inventory.waste', id:`mer-${Date.now()}`, inventoryId:button.dataset.id, qty, unit:$('#wasteUnit').value.trim(), reason:$('#wasteReason').value, note:$('#wasteNote').value.trim() });
      if (!res?.error) { closeModal(); toast('Merma registrada'); loadBackoffice(true); } else toast(res.serverError || 'No se pudo guardar', true);
      return true;
    }
    if (a === 'buy-count') { openCount(); return true; }
    if (a === 'buy-count-save') {
      const counts = $$('[data-count-id]').filter(i => i.value.trim()).map(i => ({ id:i.dataset.countId, qty:readNumber(i) }));
      if (!counts.length) { toast('No has contado nada.', true); return true; }
      const res = await commit({ type:'inventory.count', id:`cnt-${Date.now()}`, counts, note:$('#countNote').value.trim() });
      if (!res?.error) { closeModal(); const c = state.stockCounts?.[0]; toast(c ? `Recuento guardado · diferencia ${money(c.diffValue)}` : 'Recuento guardado'); loadBackoffice(true); } else toast(res.serverError || 'No se pudo guardar', true);
      return true;
    }
    if (a === 'buy-ai-save' || a === 'buy-ai-clear') {
      const body = a === 'buy-ai-clear' ? { clear:true } : { provider:$('#aiProvider').value, model:$('#aiModel').value.trim(), apiKey:$('#aiKey').value.trim() };
      if (a === 'buy-ai-clear' && !confirm('¿Quitar la clave de IA?')) return true;
      button.disabled = true; button.textContent = 'Probando…';
      try { const res = await fetch(`/api/ai/config?shop=${encodeURIComponent(shop)}`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(body) }); const data = await res.json().catch(() => ({}));
        if (!res.ok) { toast(data.error || `Error ${res.status}`, true); button.disabled = false; button.textContent = 'Probar y guardar'; return true; }
        aiConfig = data; toast(a === 'buy-ai-clear' ? 'Clave quitada' : 'IA configurada y probada'); render();
      } catch (e) { toast('Sin conexión', true); button.disabled = false; button.textContent = 'Probar y guardar'; }
      return true;
    }
    if (a === 'buy-line-add') { const first = $('#poLines .po-line'); if (first) { const row = first.cloneNode(true); $$('input', row).forEach(i => { i.value = i.dataset.po === 'unit' ? 'unidades' : ''; }); $('select', row).value = ''; $('#poLines').append(row); } return true; }
    if (a === 'buy-order-save') {
      const lines = readOrderLines(); const supplier = $('#poSupplier').value.trim();
      if (!supplier) { toast('Indica el proveedor.', true); return true; }
      if (!lines.length) { toast('Añade al menos un producto con cantidad.', true); return true; }
      const res = await commit({ type:'purchase.create', order:{ id:`po-${Date.now()}`, supplier, lines, deliveryDate:$('#poDelivery').value, note:$('#poNote').value.trim() } });
      if (!res?.error) { closeModal(); toast('Pedido guardado como borrador'); } else toast(res.serverError || 'No se pudo guardar', true);
      return true;
    }
    if (a === 'buy-copy') { const o = state.purchaseOrders.find(x => x.id === button.dataset.id); try { await navigator.clipboard.writeText(orderText(o)); toast('Texto del pedido copiado'); } catch (_) { toast('No se pudo copiar', true); } return true; }
    if (a === 'buy-mark-sent') { await commit({ type:'purchase.status', id:button.dataset.id, status:'sent', via:'manual' }); toast('Pedido marcado como enviado'); return true; }
    if (a === 'buy-cancel') { if (confirm('¿Cancelar este pedido?')) await commit({ type:'purchase.status', id:button.dataset.id, status:'cancelled' }); return true; }
    if (a === 'buy-receive') { receiving = null; openReceive(button.dataset.id); return true; }
    if (a === 'buy-receive-close') { receiving = null; closeModal(); return true; }
    if (a === 'buy-claim-copy') { if (!receiving || !receiveIncidents().length) { toast('No hay diferencias que reclamar.'); return true; } const o = state.purchaseOrders.find(x => x.id === receiving?.orderId); try { await navigator.clipboard.writeText(claimText(o)); toast('Reclamación copiada'); } catch (_) { toast('No se pudo copiar', true); } return true; }
    if (a === 'buy-receive-confirm') {
      const r = receiving; if (!r) return true;
      const incidents = receiveIncidents();
      const res = await commit({ type:'purchase.receive', id:r.orderId, deliveryNoteNumber:$('#rcvNumber').value.trim(), updateCosts:$('#rcvUpdateCosts').checked,
        received:r.rows.filter(x => x.receivedQty > 0).map(x => ({ inventoryId:x.inventoryId, name:x.name, qty:x.receivedQty, unit:x.unit, unitPrice:x.notePrice || x.agreedPrice })), incidents });
      if (!res?.error) { receiving = null; closeModal(); toast(incidents.length ? 'Recepción guardada con incidencias' : 'Recepción guardada · stock actualizado'); } else toast(res.serverError || 'No se pudo guardar', true);
      return true;
    }
    if (a === 'buy-suppliers-save') {
      const suppliers = $$('[data-supplier-row]').map(row => ({ ...(supplierByName($('[data-sup="name"]', row).value.trim()) || {}), ...Object.fromEntries(['name', 'contact', 'phone', 'email', 'orderDays'].map(k => [k, $(`[data-sup="${k}"]`, row).value.trim()])), minOrder:readNumber($('[data-sup="minOrder"]', row)) })).filter(s => s.name);
      await commit({ type:'suppliers.update', suppliers }); toast('Proveedores guardados'); return true;
    }
    if (a === 'buy-phones-save') { await commit({ type:'settings.update', patch:{ assistantPhones:$('#assistantPhones').value.split(/[,;\s]+/).filter(Boolean) } }); toast('Números guardados'); return true; }
    if (a === 'buy-assistant-send') {
      const text = $('#assistantInput').value.trim(); if (!text) return true;
      assistantLog.push({ me:true, text }); assistantLog.push({ text:'…' }); render();
      try {
        const res = await fetch(`/api/assistant/test?shop=${encodeURIComponent(shop)}`, { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ text }) });
        const data = await res.json().catch(() => ({}));
        assistantLog[assistantLog.length - 1] = { text: res.ok ? data.reply : `⚠️ ${data.error || 'Error ' + res.status}` };
      } catch (e) { assistantLog[assistantLog.length - 1] = { text:`⚠️ ${e.message}` }; }
      assistantLog = assistantLog.slice(-20); await loadRemoteState(); render(); return true;
    }
    return false;
  }
  document.addEventListener('change', event => {
    const albaran = event.target.closest('[data-albaran-upload]');
    if (albaran) { readDeliveryNote(albaran.files?.[0]); return; }
    const notePhoto = event.target.closest('[data-note-upload]');
    if (notePhoto) { readNotePhoto(notePhoto.files?.[0]); return; }
    if (event.target.id === 'aiProvider') { const p = aiConfig?.providers?.[event.target.value]; if (p) { $('#aiModel').value = aiConfig.provider === event.target.value ? aiConfig.model : p.defaultModel; $('#aiKey').placeholder = aiConfig.provider === event.target.value && aiConfig.keySet ? 'Déjala en blanco para mantener la actual' : p.keyHint; const link = $('#aiKeyUrl'); if (link) { link.href = p.keyUrl; link.textContent = p.keyUrl; } } return; }
    const nl = event.target.closest('[data-nl]');
    if (nl && noteDraft) { try { syncNoteDraft(); } catch (e) { if (!(e instanceof BadNumber)) throw e; toast(e.message, true); return; } const t = $('#noteTotal'); if (t) t.textContent = money(noteDraft.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0)); if (nl.dataset.nl === 'inventoryId') { const inv = state.inventory.find(i => i.id === nl.value); const row = nl.closest('tr'); if (inv && !$('[data-nl="unit"]', row).value) $('[data-nl="unit"]', row).value = inv.unit || ''; } return; }
    const rcv = event.target.closest('[data-rcv]');
    if (rcv && receiving) {
      // Actualización en el sitio: re-renderizar el modal aquí se come el clic del botón que provocó el blur.
      const row = receiving.rows[Number(rcv.dataset.i)], typed = parseNumber(rcv.value);
      if (Number.isNaN(typed)) { toast(`«${rcv.value}» no es un número. Escríbelo así: 12,50.`, true); rcv.value = numberText(row[rcv.dataset.rcv]); return; }
      row[rcv.dataset.rcv] = typed ?? 0; if (rcv.dataset.rcv === 'receivedQty') row.missing = false;
      row.issues = receiveIssues(row);
      const tr = rcv.closest('tr'); tr.classList.toggle('buy-row-bad', row.issues.length > 0);
      tr.lastElementChild.innerHTML = row.issues.length ? `<span class="buy-bad-text">${esc(row.issues.join('; '))}</span>` : '✓';
      const summary = $('#rcvSummary'); if (summary) summary.innerHTML = receiveSummary();
    }
  });
  document.addEventListener('click', event => {
    const link = event.target.closest('[data-sent-order]');
    if (link) { const o = (state.purchaseOrders || []).find(x => x.id === link.dataset.sentOrder); if (o?.status === 'draft') commit({ type:'purchase.status', id:o.id, status:'sent', via:link.dataset.via }); }
  });
  document.addEventListener('input', event => {
    const c = event.target.closest('[data-count-id]'); if (!c) return;
    const cell = $(`[data-count-diff="${c.dataset.countId}"]`); if (!cell) return;
    const counted = parseNumber(c.value);
    if (counted === null || Number.isNaN(counted)) { cell.textContent = '—'; return; }
    const diff = Math.round((counted - Number(c.dataset.expected)) * 1000) / 1000;
    const item = state.inventory.find(i => i.id === c.dataset.countId);
    const value = item && item.kind !== 'bottle' ? (convertQty(diff, item.unit, item.costUnit || item.unit) ?? 0) * unitCostOf(item) : 0;
    cell.innerHTML = `<span class="${diff < 0 ? 'buy-bad-text' : ''}">${diff > 0 ? '+' : ''}${fmtQty(diff)}${value ? ' · ' + money(value) : ''}</span>`;
  });
  document.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target.id === 'assistantInput') $('[data-action="buy-assistant-send"]')?.click(); });

  let tableModalOpen = false;
  function showModal(content, wide = false) {
    tableModalOpen = false;
    $('#modalRoot').innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true">${content}</div></div>`;
  }
  function closeModal() { tableModalOpen = false; $('#modalRoot').innerHTML = ''; }
  // Con la X, con «Cerrar» o tocando fuera: la mesa queda guardada y se vuelve al salón.
  function leaveTable() {
    closeModal();
    if (staffTableMode) { staffTableMode = false; activeTable = null; cart = []; setView('salon'); }
  }
  // Otro dispositivo cambió algo: la ventana de la mesa abierta se pone al día sin
  // perder el punto donde estaba (así se puede trabajar en el móvil y en la caja a la vez).
  function refreshOpenTableModal() {
    if (!tableModalOpen || !staffTableMode || !activeTable || !$('#modalRoot').innerHTML) return;
    if (!state.tables.some(t => t.id === activeTable)) { closeModal(); return; }
    // Si se está escribiendo un extra especial, se espera a que termine.
    const root = $('#modalRoot'), el = document.activeElement;
    if ((el && root.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) || root.querySelector('details.special-extra[open]')) { clearTimeout(refreshOpenTableModal.t); refreshOpenTableModal.t = setTimeout(refreshOpenTableModal, 1500); return; }
    const box = $('#modalRoot .modal'), top = box ? box.scrollTop : 0;
    renderTableOrderModal();
    const again = $('#modalRoot .modal'); if (again) again.scrollTop = top;
  }

  function openCart() {
    showModal(`<div class="modal-head"><div><h2>Tu pedido</h2><p>${esc(activeTable ? `Mesa ${activeTable}` : 'Para recoger')} · Revisa antes de confirmar</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      ${cart.map((item,index) => `<div class="cart-line"><div><strong>${esc(item.qty)} × ${esc(item.name)}</strong>${item.modifiers.length ? `<small>${esc(item.modifiers.join(', '))}</small>` : ''}<small><button class="stock-toggle" data-cart-remove="${index}">Quitar</button></small></div><strong>${money(item.total*item.qty)}</strong></div>`).join('') || '<div class="empty-state">Tu pedido está vacío.</div>'}
      <div class="cart-total"><span>Total</span><span>${money(cartTotal())}</span></div><div class="modal-actions"><button class="btn" data-action="close-modal">Seguir mirando</button><button class="btn btn-primary" data-action="confirm-order" ${cart.length ? '' : 'disabled'}>Confirmar pedido</button></div>`, false);
  }

  // Los clientes piden desde su móvil. Con la web enlazada, el QR lleva a la web. Sin ella, a este
  // ordenador por el wifi del local: 127.0.0.1 solo existe dentro del propio ordenador.
  const onThisComputer = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  function customerBase() {
    if (hub?.cloudUrl) return hub.cloudUrl;
    return hub && onThisComputer && hub.lan?.length ? `http://${hub.lan[0]}:${hub.port || 9101}` : location.origin;
  }
  function qrUrl(tableId = null) {
    const url = new URL('/', customerBase());
    url.searchParams.set('shop', shop);
    url.searchParams.set('pedido', '1');
    if (tableId) url.searchParams.set('mesa', tableId);
    else url.searchParams.set('llevar', '1');
    return url.toString();
  }

  function openQr(tableId = null) {
    const link = qrUrl(tableId);
    const label = tableId ? `Mesa ${tableId}` : 'Carta y pedido para recoger';
    const reach = !hub || hub.cloudUrl ? '' : onThisComputer && !hub.lan?.length
      ? 'Este ordenador no está conectado a ninguna red, así que el QR todavía no se puede abrir desde un móvil.'
      : 'Este ordenador no está enlazado con la web: el QR solo abre la carta a quien esté conectado al wifi del local, y hay que volver a imprimirlo si el ordenador cambia de dirección. Se enlaza en Owner › Configuración › Hardware e impresoras.';
    showModal(`<div class="modal-head"><div><h2>QR · ${esc(label)}</h2><p>Escanéalo con la cámara del móvil para abrir la carta.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="qr-layout"><div class="qr-image-wrap"><img src="${window.KouzinaQr.src(link)}" alt="Código QR para ${esc(label)}"></div><div><p class="panel-intro">${tableId ? 'Este QR abre la carta con la mesa ya seleccionada.' : 'Este QR abre la carta para pedir y recoger.'} Puedes copiar el enlace o imprimir esta ficha.</p>${reach ? `<div class="inline-note">⚠️ <span>${esc(reach)}</span></div>` : ''}<div class="qr-url">${esc(link)}</div><div class="modal-actions"><button class="btn" data-action="copy-qr" data-url="${esc(link)}">Copiar enlace</button><button class="btn btn-primary" data-action="print-qr">Imprimir QR</button></div></div></div>`, true);
  }

  // Factura completa (F1): el cliente da su NIF (o documento extranjero),
  // nombre o razón social y dirección. Se registra en VERI*FACTU.
  const CUSTOMER_COUNTRIES = [['ES','España'],['PT','Portugal'],['FR','Francia'],['DE','Alemania'],['IT','Italia'],['GB','Reino Unido'],['NL','Países Bajos'],['BE','Bélgica'],['IE','Irlanda'],['US','Estados Unidos'],['MX','México'],['AR','Argentina'],['CO','Colombia']];
  function customerInvoiceFields() {
    const off = !state.fiscal?.enabled;
    return `<div id="customerInvoice" class="panel" style="margin:10px 0;padding:12px" hidden>
      ${off ? '<div class="inline-note">⚠️ <span>Para emitir facturas activa la facturación en <strong>Configuración → Facturación</strong>.</span></div>' : ''}
      <div class="form-row"><div class="form-field"><label for="custCountry">País del cliente</label><select id="custCountry">${CUSTOMER_COUNTRIES.map(([c,n])=>`<option value="${c}">${n}</option>`).join('')}<option value="__other">Otro país…</option></select></div>
      <div class="form-field" id="custOtherField" hidden><label for="custOther">Código del país (2 letras)</label><input id="custOther" maxlength="2" placeholder="Ej. CH"></div>
      <div class="form-field" id="custTypeField" hidden><label for="custIdType">Documento</label><select id="custIdType"><option value="03">Pasaporte</option><option value="02">NIF-IVA (UE)</option><option value="04">Documento oficial del país</option><option value="06">Otro</option></select></div></div>
      <div class="form-row"><div class="form-field"><label for="custNif" id="custNifLabel">NIF / CIF</label><input id="custNif" maxlength="20" autocomplete="off" placeholder="Ej. B12345674"></div>
      <div class="form-field"><label for="custName">Nombre o razón social</label><input id="custName" maxlength="120" autocomplete="off"></div></div>
      <div class="form-field"><label for="custAddress">Dirección</label><input id="custAddress" maxlength="200" autocomplete="off" placeholder="Calle, número, CP y ciudad"></div>
    </div>`;
  }
  function wireCustomerInvoice() {
    const toggle = $('#tableInvoice'), box = $('#customerInvoice');
    if (!toggle || !box) return;
    toggle.addEventListener('change', () => { box.hidden = !toggle.checked; if (toggle.checked) $('#custNif')?.focus(); });
    $('#custCountry')?.addEventListener('change', e => {
      const foreign = e.target.value !== 'ES';
      $('#custTypeField').hidden = !foreign; $('#custOtherField').hidden = e.target.value !== '__other';
      $('#custNifLabel').textContent = foreign ? 'Número de documento' : 'NIF / CIF';
    });
  }
  function readCustomerInvoice() {
    if (!$('#tableInvoice')?.checked) return { customer:null };
    if (!state.fiscal?.enabled) return { error:'Activa la facturación en Configuración → Facturación para emitir facturas.' };
    let country = $('#custCountry')?.value || 'ES';
    if (country === '__other') country = String($('#custOther')?.value || '').toUpperCase();
    const customer = { country, nif:$('#custNif')?.value || '', idType:$('#custIdType')?.value, name:$('#custName')?.value || '', address:$('#custAddress')?.value || '' };
    if (!/^[A-Z]{2}$/.test(country)) return { error:'Indica el país del cliente (2 letras).' };
    if (!customer.nif.trim()) return { error:country === 'ES' ? 'Falta el NIF del cliente.' : 'Falta el número de documento del cliente.' };
    if (!customer.name.trim()) return { error:'Falta el nombre o la razón social del cliente.' };
    if (!customer.address.trim()) return { error:'Falta la dirección del cliente.' };
    return { customer };
  }
  // Dos toques para lo que no tiene vuelta atrás. El segundo no vale si llega casi a la vez: un
  // doble toque sin querer borraba la mesa entera.
  function tappedTwice(button, question) {
    const armedAt = Number(button.dataset.armed || 0), label = button.textContent;
    if (armedAt) return Date.now() - armedAt > 700;
    button.dataset.armed = Date.now(); button.textContent = question; button.classList.add('is-armed');
    setTimeout(() => { delete button.dataset.armed; button.textContent = label; button.classList.remove('is-armed'); }, 5000);
    return false;
  }
  const discounted = (gross, percent) => Math.round(gross * (1 - percent / 100) * 100) / 100;
  function readDiscount() {
    const field = $('#tableDiscount'), percent = readNumber(field);
    if (percent > 100) throw Object.assign(new BadNumber('El descuento no puede pasar del 100 %.'), { field });
    return percent;
  }
  // Lo que se está cobrando y su total. `data-gross` es lo que ha visto quien cobra.
  function fillAccount(tableId) {
    const orders = getOrdersForTable(tableId), box = $('#accountLines');
    box.dataset.gross = tableTotal(tableId);
    box.innerHTML = orders.map(o=>`<section class="panel" style="margin:10px 0;padding:12px"><div class="detail-row"><strong>Comanda ${esc(o.id.slice(-6).toUpperCase())}</strong><span>${orderStatusLabel(o)}</span></div>${(o.items||[]).map(i=>`<div class="ticket-line"><span>${esc(i.qty)} × ${esc(i.name)}${i.modifiers?.length?`<small class="ticket-mods">${esc(i.modifiers.join(', '))}</small>`:''}</span><strong>${money(i.lineTotal||0)}</strong></div>`).join('')}${o.splitPaidCount?`<div class="detail-row"><span>Falta por pagar</span><strong>${money(o.remainingTotal)}</strong></div>`:''}</section>`).join('');
    showDue();
  }
  function showDue() {
    const gross = Number($('#accountLines').dataset.gross); let percent = NaN;
    try { percent = readDiscount(); } catch (_) {}
    $('#tableDue').textContent = Number.isNaN(percent) ? '—' : money(discounted(gross, percent));
    $('#tableBefore').textContent = percent > 0 ? `Sin descuento: ${money(gross)}` : '';
  }
  function openTableAccount(tableId) {
    const orders = getOrdersForTable(tableId);
    if (!orders.length) { toast('Esta mesa no tiene cuentas pendientes.', true); return; }
    showModal(`<div class="modal-head"><div><h2>Cobrar · Mesa ${esc(tableId)}</h2><p>${counted(orders.length, 'comanda', 'comandas')}</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="modal-actions" style="justify-content:flex-start;margin-top:0"><button class="btn" data-action="back-to-table" data-table="${esc(tableId)}">← Volver a la mesa</button></div>
      <div id="accountLines"></div>
      <div class="form-row"><div class="form-field"><label for="tableDiscount">Descuento (%)</label><input id="tableDiscount" inputmode="decimal" autocomplete="off" placeholder="0"></div><div class="form-field"><label>Factura</label><label class="checkbox-line"><input id="tableInvoice" type="checkbox"> Factura con datos del cliente</label></div></div>
      ${customerInvoiceFields()}
      <details class="panel" style="margin:10px 0;padding:12px"><summary><strong>Ya cobrado hoy en esta mesa · ${money(paidToday(tableId).reduce((sum, p) => sum + Number(p.total || 0), 0))}</strong></summary>${tableHistoryMarkup(tableId)}</details>
      <div class="cart-total is-due"><span>Total a cobrar<small id="tableBefore"></small></span><strong id="tableDue"></strong></div>
      <div class="modal-actions"><button class="btn" data-action="print-account" data-table="${esc(tableId)}">🖶 Imprimir cuenta</button><button class="btn" data-action="table-account-close" data-table="${esc(tableId)}" data-kind="courtesy">Invitar · cortesía 100 %</button><button class="btn btn-primary" data-action="table-account-close" data-table="${esc(tableId)}" data-method="Efectivo">Cobrar · efectivo</button><button class="btn btn-primary" data-action="table-account-close" data-table="${esc(tableId)}" data-method="Tarjeta · TPV externo">Cobrar · tarjeta</button></div>`, true);
    fillAccount(tableId);
    $('#tableDiscount').addEventListener('input', showDue);
    wireCustomerInvoice();
  }

  function openTable(tableId) {
    const table=state.tables.find(item=>item.id===tableId); if(!table)return;
    activeTable=tableId; staffTableMode=true; cart=[]; selectedMods={}; activeCategory=null;
    renderTableOrderModal();
  }

  function orderStatusLabel(order) {
    return order.instant ? '⚡ Pago inmediato' : order.status === 'ready' ? 'Lista' : order.status === 'preparing' ? 'En cocina' : 'Sin enviar a cocina';
  }
  // Factura de un cobro ya hecho (el cliente la pide después de pagar).
  // `day`: su día en el libro de ventas, si puede que ya no esté en el estado.
  function paidInvoiceButton(p, day = '') {
    if (p.courtesy || !(Number(p.total) > 0)) return '';
    const done = ['F1','F3'].includes(p.invoice?.tipo) ? p.invoice : null;
    if (done) return ` <small class="ticket-mods">🧾 Factura ${esc(done.numSerie)}${done.customerName ? ` · ${esc(done.customerName)}` : ''}</small>`;
    if (state.hub?.managed && !hub) return ''; // en la web de un local con servidor, la emite el local
    return ` <button class="btn btn-small" data-action="paid-invoice" data-id="${esc(p.id)}" data-day="${esc(day)}">🧾 Factura</button>`;
  }
  const findPaid = id => state.paid.find(item => item.id === id) || window.KouzinaVentas?.findPaid(id);
  function openPaidInvoice(paidId, day = '') {
    const p = findPaid(paidId);
    if (!p) { toast('No se encontró el cobro.', true); return; }
    const ticket = p.invoice?.tipo === 'F2' ? p.invoice : null;
    showModal(`<div class="modal-head"><div><h2>Factura de un cobro</h2><p>${esc(p.tableId || 'Recogida')} · ${money(p.total)} · ${esc(p.method || '')}</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <p class="panel-intro">${ticket ? `Sustituye al tique (factura simplificada) <strong>${esc(ticket.numSerie)}</strong> por una factura completa con los mismos importes.` : 'Se emite una factura completa con los datos del cliente por este cobro.'}</p>
      <input type="checkbox" id="tableInvoice" checked hidden>
      ${customerInvoiceFields().replace('id="customerInvoice" class="panel" style="margin:10px 0;padding:12px" hidden', 'id="customerInvoice" class="panel" style="margin:10px 0;padding:12px"')}
      <div class="modal-actions"><button class="btn btn-primary" data-action="paid-invoice-confirm" data-id="${esc(p.id)}" data-day="${esc(day)}">Emitir factura</button></div>`);
    wireCustomerInvoice();
    $('#custNif')?.focus();
  }
  function tableHistoryMarkup(tableId) {
    const today = paidToday(tableId);
    const voids = (state.voids || []).filter(v => v.tableId === tableId && Number(v.at || 0) >= window.KouzinaVentas.dayStart());
    if (!today.length && !voids.length) return '<div class="empty-state">Todavía no se ha cobrado nada en esta mesa hoy.</div>';
    const hour = t => new Date(Number(t)).toLocaleTimeString('es-ES', { hour:'2-digit', minute:'2-digit' });
    const rows = [
      ...today.map(p => ({ at:p.paidAt, html:`<div class="ticket-line"><span><strong>${hour(p.paidAt)} · ${esc(p.method || 'Cobro')}${p.partial ? ` · parte ${esc(p.part)}/${esc(p.parts)}` : ''}${p.discountPercent ? ` · dto. ${esc(p.discountPercent)}%` : ''}</strong>${paidInvoiceButton(p)}${p.items?.length && (!p.partial || p.last) ? `<small class="ticket-mods">${esc(p.items.map(i => `${i.qty}× ${i.name}`).join(', '))}</small>` : ''}</span><strong>${money(p.total)}</strong></div>` })),
      ...voids.map(v => ({ at:v.at, html:`<div class="ticket-line"><span><strong>${hour(v.at)} · Pedido cancelado${v.por === 'cliente' ? ' por el cliente' : ''}</strong><small class="ticket-mods">${esc((v.items || []).map(i => `${i.qty}× ${i.name}`).join(', '))}</small></span><strong style="text-decoration:line-through;color:var(--muted)">${money(v.total)}</strong></div>` }))
    ].sort((a, b) => b.at - a.at);
    return rows.map(r => r.html).join('') + `<div class="cart-total"><span>Cobrado hoy en esta mesa</span><strong>${money(today.reduce((sum, p) => sum + Number(p.total || 0), 0))}</strong></div>`;
  }
  const lineKeyOf = l => JSON.stringify([l.itemId, l.modifiers || [], (l.courses || []).map(c => c.optionId)]);
  function renderTableOrderModal() {
    const table=state.tables.find(item=>item.id===activeTable); if(!table)return;
    const menu=filledMenu(), category=currentCategory(menu);
    const existing=getOrdersForTable(activeTable);
    const total=tableTotal(activeTable);
    const categoryTabs=menu.map(cat=>`<button type="button" class="category-tile ${cat===category?'is-active':''}" data-category="${esc(cat.id)}"><span class="category-icon">${esc(cat.icon||'🍴')}</span><span><span class="category-name">${esc(cat.name)}</span><span class="category-meta">${counted(cat.items.length,'producto','productos')}</span></span></button>`).join('');
    const products=category?category.items.map(item=>renderMenuItem(item,true)).join(''):'<div class="empty-state">No hay productos en la carta.</div>';
    const lines=existing.flatMap(order=>(order.items||[]).map((item,index)=>({order,item,index})));
    const account=lines.length?lines.map(({order,item,index})=>`<div class="ticket-line"><span><strong>${esc(item.qty)} × ${esc(item.name)}</strong><small class="ticket-mods">${esc([orderStatusLabel(order),...(item.modifiers||[])].join(' · '))}</small></span><span style="display:flex;gap:8px;align-items:center"><strong>${money(item.lineTotal||0)}</strong>${order.splitPaidCount?'':`<span class="qty-stepper"><button type="button" class="btn btn-small" data-action="table-item-remove" data-order="${esc(order.id)}" data-index="${index}" data-key="${esc(lineKeyOf(item))}" aria-label="Quitar uno de ${esc(item.name)}">−</button><button type="button" class="btn btn-small" data-action="table-item-more" data-order="${esc(order.id)}" data-index="${index}" aria-label="Añadir otro ${esc(item.name)}">+</button></span>`}</span></div>`).join(''):'<div class="empty-state">La mesa está vacía. Toca productos de la carta y se guardan solos.</div>';
    const pendingKitchen=existing.filter(order=>order.status==='new').length;
    showModal(`<div class="modal-head"><div><h2>Mesa ${esc(table.id)} · ${money(total)}</h2><p>${esc(table.area||'Sala')} · todo se guarda al momento; ciérrala y vuelve cuando quieras</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="modal-actions" style="justify-content:flex-start;margin-top:0">${lines.length?`<button class="btn btn-primary" data-action="table-account" data-table="${esc(activeTable)}">Cobrar ${money(total)}</button>`:''}${pendingKitchen?`<button class="btn" data-action="send-kitchen" data-table="${esc(activeTable)}">Enviar a cocina (${pendingKitchen})</button>`:''}${lines.length?`<button class="btn" data-action="table-cancel" data-table="${esc(activeTable)}">Cancelar pedido</button>`:''}</div>
      ${window.KouzinaReservas?.tableNote(activeTable) || ''}
      <section class="panel" style="margin-top:12px;padding:14px"><div class="detail-row"><h3>Cuenta de la mesa</h3><strong>${money(total)}</strong></div>${account}</section>
      <div class="menu-section-head"><h3>Añadir productos</h3><span class="mod-label">Toca un producto y queda guardado en la mesa</span></div>
      <div class="category-grid">${categoryTabs}</div>
      ${category?`<div class="menu-section-head"><h3>${esc(category.name)}</h3><span class="mod-label">${counted(category.items.length,'producto','productos')}</span></div>`:''}
      <div class="menu-grid">${products}</div>
      <details class="panel" style="margin-top:16px;padding:14px"><summary><strong>Historial de hoy de esta mesa</strong></summary>${tableHistoryMarkup(activeTable)}</details>
      <div class="modal-actions"><button class="btn" data-action="show-qr" data-table="${esc(activeTable)}">▦ QR de la mesa</button>${lines.length?'':`<button class="btn" data-action="delete-table" data-table="${esc(activeTable)}">Eliminar mesa</button>`}<button class="btn" data-action="close-modal">Cerrar (se queda guardado)</button></div>`,true);
    tableModalOpen = true;
  }
  function openMenuItemEditor(itemId = null) {
    const item = itemId ? findMenuItem(itemId) : null;
    const currentCat = item ? state.menu.find(c => c.items.includes(item))?.id : currentCategory()?.id;
    const vat = item?.vatRate, own = item?.allergens, fromRecipe = item ? recipeAllergenInfo(item.id).labels : [];
    showModal(`<div class="modal-head"><div><h2>${item ? 'Editar producto' : 'Nuevo producto'}</h2><p>Se guarda en la carta, en el comandero y en la carta QR.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div id="menuItemForm"><div class="form-field"><label for="miName">Nombre</label><input id="miName" maxlength="80" value="${esc(item?.name || '')}" placeholder="Ej. Café con leche" autocomplete="off"></div>
      <div class="form-row"><div class="form-field"><label for="miPrice">Precio (IVA incluido)</label><input id="miPrice" inputmode="decimal" value="${numberText(item?.price)}" placeholder="1,80" autocomplete="off"></div>
      <div class="form-field"><label for="miVat">IVA</label><select id="miVat"><option value="">El de Facturación (${state.fiscal?.defaultVatRate ?? 10} %)</option>${[0,4,5,10,21].map(r => `<option value="${r}" ${vat === r ? 'selected' : ''}>${r} %</option>`).join('')}</select></div></div>
      <div class="form-row"><div class="form-field"><label for="miCat">Categoría</label><select id="miCat">${state.menu.map(c => `<option value="${esc(c.id)}" ${c.id === currentCat ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__new">＋ Nueva categoría…</option></select></div>
      <div class="form-field" id="miNewCatField" ${state.menu.length ? 'hidden' : ''}><label for="miNewCat">Nombre de la categoría</label><input id="miNewCat" maxlength="40" placeholder="Ej. Bebidas"></div></div>
      <div class="form-field"><label for="miDesc">Descripción (opcional)</label><input id="miDesc" maxlength="300" value="${esc(item?.description || '')}"></div>
      <fieldset class="pick" id="miAllergens"><legend>Alérgenos</legend>${EU_ALLERGENS.map(([id, label, , short]) => `<label title="${esc(label)}"><input type="checkbox" value="${id}" ${own?.includes(id) ? 'checked' : ''}><span>${short}</span></label>`).join('')}<label><input type="checkbox" value="" ${own && !own.length ? 'checked' : ''}><span>Ninguno</span></label>
      <small>${fromRecipe.length ? `Por su receta ya salen: ${esc(fromRecipe.map(x => x.short).join(', '))}.` : 'Si no marcas nada, en la carta sale «Alérgenos por verificar».'}</small></fieldset></div>
      <div class="modal-actions">${item ? `<button type="button" class="btn" data-action="menu-item-remove" data-menu-id="${esc(item.id)}">Eliminar</button><button type="button" class="btn" data-action="close-modal">Cancelar</button>` : '<button type="button" class="btn" data-action="menu-item-save" data-again="1">Guardar y añadir otro</button>'}<button class="btn btn-primary" type="button" data-action="menu-item-save" data-menu-id="${esc(item?.id || '')}">${item ? 'Guardar' : 'Añadir a la carta'}</button></div>`);
    $('#miCat').addEventListener('change', e => { $('#miNewCatField').hidden = e.target.value !== '__new'; if (e.target.value === '__new') $('#miNewCat').focus(); });
    $('#miAllergens').addEventListener('change', e => { for (const box of $$('input', e.currentTarget)) if (e.target.checked && !box.value !== !e.target.value) box.checked = false; });
    $('#menuItemForm').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input:not([type=checkbox])')) $('#modalRoot .btn-primary').click(); });
    if (!item) $('#miName').focus();
  }
  async function saveMenuItemFromModal(itemId, again = false) {
    const name = $('#miName').value.trim(), price = parseMoney($('#miPrice').value), cat = $('#miCat').value, newCat = cat === '__new' ? $('#miNewCat').value.trim() : '';
    const missing = !name ? ['#miName', 'Escribe el nombre del producto.']
      : price === null ? ['#miPrice', 'Falta el precio. Si no se cobra, pon 0.']
      : Number.isNaN(price) ? ['#miPrice', 'Revisa el precio (por ejemplo 1,80).']
      : cat === '__new' && !newCat ? ['#miNewCat', 'Escribe el nombre de la nueva categoría.'] : null;
    if (missing) { toast(missing[1], true); $(missing[0]).focus(); return; }
    const id = itemId || `${plainName(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'producto'}-${Math.random().toString(36).slice(2, 6)}`;
    const picked = $$('#miAllergens input:checked').map(box => box.value);
    const r = await commit({ type:'menu.item.save', id, name, price, vatRate:$('#miVat').value, description:$('#miDesc').value, categoryId:newCat ? '' : cat, categoryName:newCat, allergens:picked.length ? picked.filter(Boolean) : null });
    if (r?.error) { toast(`No se pudo guardar: ${r.serverError || 'error del servidor'}`, true); return; }
    activeCategory = state.menu.find(c => c.items.some(i => i.id === id))?.id || activeCategory;
    closeModal(); render(); toast(itemId ? 'Producto actualizado' : `Añadido a la carta: ${name}`);
    if (again) openMenuItemEditor();
  }
  const CATEGORY_ICONS = ['🍴','☀️','🍞','🥐','🥪','🥗','🍲','🍽️','🍳','🥩','🐟','🍕','🍔','☕','🥤','🍺','🍷','🍰','🍦','🧒'];
  function openCategoryEditor(id) {
    const cat = state.menu.find(c => c.id === id); if (!cat) return;
    const icon = cat.icon || '🍴';
    showModal(`<div class="modal-head"><div><h2>Editar categoría</h2><p>Así se ve en el comandero y en la carta de los clientes.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="form-field"><label for="catName">Nombre</label><input id="catName" maxlength="40" value="${esc(cat.name)}" autocomplete="off"></div>
      <fieldset class="pick is-icons" id="catIcon"><legend>Icono</legend>${[...new Set([icon, ...CATEGORY_ICONS])].map(x => `<label><input type="radio" name="catIcon" value="${esc(x)}" ${x === icon ? 'checked' : ''}><span>${esc(x)}</span></label>`).join('')}
      ${cat.items.length ? '<small>Para eliminarla, antes mueve o elimina sus productos.</small>' : ''}</fieldset>
      <div class="modal-actions">${cat.items.length ? '' : `<button type="button" class="btn" data-action="menu-category-remove" data-id="${esc(id)}">Eliminar</button>`}<button type="button" class="btn" data-action="close-modal">Cancelar</button><button type="button" class="btn btn-primary" data-action="menu-category-save" data-id="${esc(id)}">Guardar</button></div>`);
  }
  async function saveCategoryFromModal(id, remove) {
    const name = $('#catName').value.trim();
    if (!remove && !name) { toast('Escribe el nombre de la categoría.', true); return; }
    const r = await commit(remove ? { type:'menu.category.remove', id } : { type:'menu.category.save', id, name, icon:$('#catIcon input:checked')?.value });
    if (r.error) { toast(`No se pudo guardar: ${r.serverError || 'error del servidor'}`, true); return; }
    closeModal(); toast(remove ? 'Categoría eliminada' : 'Categoría guardada');
  }
  function openAddTable(area = 'Sala') {
    showModal(`<div class="modal-head"><div><h2>Nueva mesa</h2><p>Añade una ventana al plano del salón.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="form-row"><div class="form-field"><label for="newTableId">Código de mesa</label><input id="newTableId" name="id" placeholder="Ej. B7" maxlength="8" required></div><div class="form-field"><label for="newTableArea">Zona</label><select id="newTableArea" name="area"><option ${area === 'Sala' ? 'selected' : ''}>Sala</option><option ${area === 'Terraza' ? 'selected' : ''}>Terraza</option><option ${area === 'Barra' ? 'selected' : ''}>Barra</option></select></div></div><div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="button" data-action="save-new-table">Añadir mesa</button></div>`);
  }

  function consumeLocalInventory(order) {
    for (const line of (order.items||[])) for (const item of state.inventory.filter(i=>i.menuItemId && i.menuItemId===line.itemId)) {
      if(item.kind==='bottle') item.remainingMl=Math.max(0,Number(item.remainingMl||0)-Number(item.consumptionMlPerSale||item.servingMl||50)*Number(line.qty||1));
      else item.quantity=Math.max(0,Number(item.quantity||0)-Number(line.qty||1));
    }
  }

  function applyAction(action) {
    switch (action.type) {
      case 'order.create': {
        const exists = state.orders.some(order => order.id === action.order.id);
        if (!exists) {
          const order = action.order;
          if (allItemsInstant(order.items)) {
            order.instant = true;
            order.status = 'ready';
            order.items = order.items.map(item => ({ ...item, done:true }));
          } else {
            order.instant = false;
          }
          state.orders.unshift(order);
        }
        break;
      }
      case 'order.cancel':
        state.orders = state.orders.filter(order => order.id !== action.id);
        break;
      case 'table.item.add': {
        const instant = isInstantMenuItem(action.item.itemId);
        let order = state.orders.find(o => o.tableId === action.tableId && o.source === 'staff' && !o.splitPaidCount && (instant ? (o.instant && o.status === 'ready') : (!o.instant && o.status === 'new')));
        if (!order) { order = { id:action.orderId, tableId:action.tableId, source:'staff', status:instant ? 'ready' : 'new', instant, createdAt:Date.now(), cancelUntil:Date.now(), pickupCode:null, pickupArrived:false, items:[], total:0 }; state.orders.unshift(order); }
        const key = l => JSON.stringify([l.itemId, l.modifiers || [], (l.courses || []).map(c => c.optionId)]);
        const same = order.items.find(l => key(l) === key(action.item));
        if (same) { same.qty += action.item.qty; same.lineTotal = Math.round((same.lineTotal + action.item.lineTotal) * 100) / 100; }
        else order.items.push({ ...action.item, done:instant });
        order.total = Math.round(order.items.reduce((sum, l) => sum + Number(l.lineTotal || 0), 0) * 100) / 100;
        break;
      }
      case 'table.item.remove': {
        const order = state.orders.find(o => o.id === action.orderId);
        if (order && action.key && order.items[action.index] && lineKeyOf(order.items[action.index]) !== action.key) action = { ...action, index:order.items.findIndex(l => lineKeyOf(l) === action.key) };
        const line = order?.items[action.index];
        if (!line) break;
        const unit = line.lineTotal / Math.max(1, line.qty);
        if (line.qty > 1) { line.qty -= 1; line.lineTotal = Math.round((line.lineTotal - unit) * 100) / 100; } else order.items.splice(action.index, 1);
        if (!order.items.length) state.orders = state.orders.filter(o => o.id !== order.id);
        else order.total = Math.round(order.items.reduce((sum, l) => sum + Number(l.lineTotal || 0), 0) * 100) / 100;
        break;
      }
      case 'table.cancel':
        state.orders = state.orders.filter(o => o.tableId !== action.tableId);
        break;
      case 'order.status': {
        const order = state.orders.find(item => item.id === action.id);
        if (order && order.status === 'new') order.status = 'preparing';
        break;
      }
      case 'order.item': {
        const order = state.orders.find(item => item.id === action.id);
        if (order && order.status === 'preparing' && order.items[action.index]) {
          order.items[action.index].done = Boolean(action.done);
          if (order.items.every(item => item.done)) order.status = 'ready';
        }
        break;
      }
      case 'order.pay.partial': { const order=state.orders.find(o=>o.id===action.id); if(order){ const amount=Math.min(Number(order.remainingTotal ?? order.total),Number(action.amount)||0); order.remainingTotal=Math.max(0,Math.round(((order.remainingTotal ?? order.total)-amount)*100)/100); order.splitPaidCount=Number(order.splitPaidCount||0)+1; state.paid.unshift({id:order.id,tableId:order.tableId,total:amount,method:action.method,paidAt:action.at||Date.now(),partial:true,part:order.splitPaidCount,parts:action.splitCount,offline:action.offline}); if(order.remainingTotal<=0.009) { consumeLocalInventory(order); state.orders=state.orders.filter(o=>o.id!==order.id); } } break; }
      case 'table.account.close': {
        const ids=Array.isArray(action.orderIds)?action.orderIds:[];
        const orders=state.orders.filter(o=>o.tableId===action.tableId && ids.includes(o.id));
        if(orders.length){
          const gross=orders.reduce((sum,o)=>sum+Number(o.remainingTotal ?? o.total ?? 0),0);
          const discount=Math.max(0,Math.min(100,Number(action.discountPercent)||0));
          const courtesy=Boolean(action.courtesy);
          const total=courtesy?0:Math.round(gross*(1-discount/100)*100)/100;
          state.paid.unshift({id:crypto.randomUUID?crypto.randomUUID():`acct-${Date.now()}`,tableId:action.tableId,total,gross,discountPercent:discount,method:courtesy?'Invitación / cortesía':action.method,paidAt:action.at||Date.now(),offline:action.offline,orderIds:orders.map(o=>o.id),courtesy,invoiceRequested:Boolean(action.invoiceRequested)});
          orders.forEach(consumeLocalInventory);
          state.orders=state.orders.filter(o=>!ids.includes(o.id));
        }
        break;
      }
      case 'order.pay': {
        const index = state.orders.findIndex(item => item.id === action.id);
        if (index >= 0) {
          const order = state.orders.splice(index,1)[0];
          state.paid.unshift({ id:order.id, tableId:order.tableId, total:Number(order.remainingTotal ?? order.total), method:action.method, paidAt:action.at || Date.now(), offline:action.offline });
          consumeLocalInventory(order);
        }
        break;
      }
      case 'call.create': state.calls.unshift(action.call); break;
      case 'call.dismiss': state.calls = state.calls.filter(call => call.id !== action.id); break;
      case 'table.create': if (!state.tables.some(table => table.id === action.table.id)) state.tables.push(action.table); break;
      case 'table.delete': state.tables = state.tables.filter(table => table.id !== action.id); break;
      case 'pickup.arrived': {
        const order = state.orders.find(item => item.id === action.id);
        if (order) order.pickupArrived = true;
        break;
      }
      case 'menu.item.save': saveMenuItem(state.menu, action); break;
      case 'menu.item.remove': removeMenuItem(state.menu, action.id); state.recipes = (state.recipes || []).filter(r => r.menuItemId !== action.id); break;
      case 'menu.category.save': saveCategory(state.menu, action); break;
      case 'menu.category.remove': state.menu = state.menu.filter(c => c.id !== action.id || c.items.length); break;
      case 'menu.toggle': {
        const item = findMenuItem(action.id);
        if (item) item.available = item.available === false ? true : false;
        break;
      }
      case 'menu.package.update': {const item=findMenuItem(action.itemId);if(item){item.kind='package';item.price=Number(action.price)||0;item.courses=action.courses||[];}break;}
      case 'menu.modifiers.set': { const item = findMenuItem(action.id); if (item) item.modifiers = (action.modifiers || []).filter(m => m && m.name).map(m => ({ id:String(m.id || m.name), name:String(m.name), price:Number(m.price) || 0 })); break; }
      case 'menu.instant.toggle': { const item = findMenuItem(action.id); if (item) item.instantPayment = item.instantPayment !== true; break; }
      case 'menu.media.update': { const item = findMenuItem(action.itemId); if (item && action.patch) for (const [key, value] of Object.entries(action.patch)) { if (value === null) delete item[key]; else item[key] = value; } break; }
      case 'settings.update': {
        state.settings = state.settings || { instantPaymentAll:true };
        const patch = action.patch || {};
        if ('instantPaymentAll' in patch) state.settings.instantPaymentAll = patch.instantPaymentAll === true;
        break;
      }
      case 'inventory.update': state.inventory = action.inventory; break;
      case 'expense.create': state.expenses.unshift(action.expense); break;
      case 'recipes.update': state.recipes = action.recipes; break;
      default: break;
    }
    saveLocalState();
  }

  // Sin conexión, la acción se guarda con la hora a la que se hizo y se envía al volver.
  const PAYMENTS = ['order.pay', 'order.pay.partial', 'table.account.close'];
  function queueAction(action) {
    const queued = { ...action, offline:true, at:Date.now() };
    applyAction(queued);
    const paid = state.paid[0];
    if (PAYMENTS.includes(action.type) && paid?.paidAt === queued.at) { queued.importe = Number(paid.total || 0); queued.mesa = paid.tableId; }
    setQueue([...getQueue(), queued]);
  }
  function queuedPayments() {
    const list = getQueue().filter(a => PAYMENTS.includes(a.type));
    return { n:list.length, total:Math.round(list.reduce((s, a) => s + Number(a.importe || 0) * 100, 0)) / 100 };
  }
  // Un cobro hecho sin conexión que el servidor no admite no se puede perder sin más: queda
  // avisado en la caja de este aparato hasta que alguien lo revise.
  const refusedKey = `kouzina:${shop}:cobros-sin-apuntar`;
  const refusedPayments = () => { try { return JSON.parse(localStorage.getItem(refusedKey)) || []; } catch (_) { return []; } };
  const setRefusedPayments = list => { try { localStorage.setItem(refusedKey, JSON.stringify(list)); } catch (_) {} };

  async function commit(action) {
    // En la web de un local con servidor propio no se cobra, tampoco sin conexión: al volver se rechazaría.
    if (state.hub?.managed && !hub && PAYMENTS.includes(action.type)) return { offline:false, error:new Error('API 409'), serverError:'este local cobra desde su propio ordenador. Hazlo desde el TPV del local' };
    // Con su identificador, repetir el envío de un cobro que ya llegó no lo apunta dos veces.
    if (PAYMENTS.includes(action.type)) action = { ...action, op:crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    if (offline) {
      queueAction(action);
      render();
      return { offline:true };
    }
    try {
      const response = await fetch(`/api/action?shop=${encodeURIComponent(shop)}`, {
        method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(action),
        ...(action.op ? { signal:AbortSignal.timeout?.(10000) } : {}) // un cobro no espera a un servidor apagado: se guarda y se reintenta
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        const error = new Error(`API ${response.status}`);
        return (setConnection(true), { offline:false, error, serverError:failure.error || '' });
      }
      const payload = await response.json();
      await pressing;
      if (payload.state) state = normalizeRemoteState(payload.state);
      else applyAction(action);
      saveLocalState();
      render();
      return finishAction(action, payload.invoices);
    } catch (error) {
      // An HTTP rejection is not an offline event: never fake a successful local payment.
      if (/^API \d+/.test(String(error?.message||''))) {
        setConnection(true);
        return { offline:false, error };
      }
      // Se perdió la respuesta, pero el cobro llegó: el servidor ya lo ha difundido.
      const arrived = action.op && state.paid.find(p => p.op === action.op);
      if (arrived) return finishAction(action, arrived.invoice ? [arrived.invoice.numSerie] : []);
      queueAction(action);
      render();
      setConnection(false);
      return { offline:true }; // guardada: no es un error, se envía al volver
    }
  }
  function finishAction(action, invoices = []) {
    if (invoices.length) printIssuedInvoices(invoices);
    printSaleReceipt(action, invoices);
    return { offline:false, invoices };
  }

  function normalizeRemoteState(remote) {
    return { ...defaultState(), ...remote, menu:Array.isArray(remote.menu) ? remote.menu : structuredClone(DEFAULT_MENU), tables:Array.isArray(remote.tables) ? remote.tables : structuredClone(DEFAULT_TABLES), orders:Array.isArray(remote.orders) ? remote.orders : [], paid:Array.isArray(remote.paid) ? remote.paid : [], calls:Array.isArray(remote.calls) ? remote.calls : [], expenses:Array.isArray(remote.expenses) ? remote.expenses : [], inventory:Array.isArray(remote.inventory) ? remote.inventory : structuredClone(DEFAULT_INVENTORY), recipes:Array.isArray(remote.recipes) ? remote.recipes : [], settings:{ instantPaymentAll:true, ...(remote.settings && typeof remote.settings === 'object' ? remote.settings : {}) } };
  }

  async function loadRemoteState() {
    if (!navigator.onLine) { setConnection(false); renderRemote(); return; }
    const known = offline;
    try {
      const response = await fetch(`/api/state?shop=${encodeURIComponent(shop)}`, { headers:{ accept:'application/json' }, signal:AbortSignal.timeout?.(15000) });
      if (!response.ok) throw new Error('API no disponible');
      const remote = await response.json();
      state = normalizeRemoteState(remote.state || remote);
      saveLocalState();
      setConnection(true);
      await renderRemote();
      await syncQueue();
      connectRealtime();
    } catch (_) {
      setConnection(false);
      if (!known) renderRemote();
    }
  }
  // Sin conexión se vuelve a probar solo. El navegador no avisa cuando lo que vuelve es el
  // servidor (se reinició el ordenador del local) o cuando solo se perdió una respuesta.
  let retrying = false, ticks = 0;
  function retryConnection() {
    if (retrying || syncBusy || !navigator.onLine || $('#demoAdminLogin')) return;
    if (!offline && ++ticks % 12) return; // con conexión, cada minuto, lo que el servidor no pudo guardar
    retrying = true;
    (offline ? loadRemoteState() : syncQueue()).finally(() => { retrying = false; });
  }

  async function syncQueue() {
    if (syncBusy || !navigator.onLine) return;
    const queue = getQueue();
    if (!queue.length) return;
    syncBusy = true;
    const remaining = [], refused = [];
    for (const action of queue) {
      try {
        const response = await fetch(`/api/action?shop=${encodeURIComponent(shop)}`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(action) });
        if (response.status >= 500 || response.status === 429) throw new Error('No se pudo sincronizar');
        // Si algo anterior no ha llegado (el pedido de este cobro, por ejemplo), se reintenta con ello.
        if (!response.ok) { (remaining.length ? remaining : refused).push(action); continue; }
        const data = await response.json();
        if (data.state) state = normalizeRemoteState(data.state);
      } catch (_) { remaining.push(action); }
    }
    setQueue([...remaining, ...getQueue().slice(queue.length)]); // y lo que se haya apuntado mientras se enviaba
    const unpaid = refused.filter(action => action.importe > 0).map(({ at, mesa, importe, method }) => ({ at, mesa, importe, method }));
    if (unpaid.length) { setRefusedPayments([...refusedPayments(), ...unpaid]); toast('Un cobro hecho sin conexión no se ha podido apuntar. Míralo en Cocina y caja.', true); }
    if (refused.length > unpaid.length) toast('Una acción pendiente ya no se puede aplicar.', true);
    saveLocalState();
    syncBusy = false;
    renderRemote();
    if (!remaining.length && refused.length < queue.length) toast('Pedidos y cobros pendientes sincronizados');
  }

  function connectRealtime() {
    if (!navigator.onLine || socket || !('WebSocket' in window)) return;
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    socket = new WebSocket(`${protocol}//${location.host}/api/realtime?shop=${encodeURIComponent(shop)}`);
    socket.addEventListener('message', event => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === 'reservas' && !customerMode) window.KouzinaReservas?.load();
        if (message.type === 'impresora' && hub && !customerMode) {
          const known = hub.printer?.pendientes?.length;
          hub.printer = message.printer; renderNotices();
          if (message.aviso && !known) toast(message.aviso, true); // con la franja ya puesta, basta con ella
        }
        if (message.type === 'state' && message.state) {
          state = normalizeRemoteState(message.state);
          saveLocalState();
          renderRemote().then(refreshOpenTableModal);
        }
      } catch (_) {}
    });
    socket.addEventListener('close', () => { socket = null; setTimeout(() => { if (!socket) loadRemoteState(); }, 3000); });
    socket.addEventListener('error', () => { socket?.close(); socket = null; });
  }

  async function confirmOrder() {
    if (!cart.length) return;
    const order = {
      id:crypto.randomUUID ? crypto.randomUUID() : `o-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
      tableId:activeTable || 'Para recoger', source:staffTableMode ? 'staff' : 'qr', status:staffTableMode ? 'new' : 'preparing',
      pickupCode:activeTable ? null : String(Math.floor(1000 + Math.random() * 9000)), pickupArrived:false,
      createdAt:Date.now(), cancelUntil:Date.now()+CANCEL_MS,
      items:cart.map(item => ({ itemId:item.itemId, name:item.name, qty:item.qty, modifiers:item.modifiers, courses:item.courses||[], lineTotal:item.total*item.qty, done:false })),
      total:cartTotal()
    };
    const wasStaffOrder=staffTableMode, wasInstant=allItemsInstant(order.items);
    const result = await commit({ type:'order.create', order });
    if (result.error) { toast(`No se ha podido enviar: ${result.serverError || 'error del servidor'}. Tu pedido sigue aquí.`, true); return; }
    const lines = cart; cart = []; selectedMods = {};
    if (wasStaffOrder) { toast(result.offline ? 'Pedido guardado en este dispositivo.' : (wasInstant ? 'Pago inmediato: listo para cobrar, no pasa por cocina.' : 'Pedido guardado en la mesa. Puedes enviarlo a cocina o cobrarlo.')); renderTableOrderModal(); return; }
    closeModal();
    shownOrder = { id:order.id, at:Date.now(), table:order.tableId, code:order.pickupCode, total:order.total, cart:lines };
    saveMine([...readMine(), shownOrder]);
    render(); window.scrollTo(0, 0);
  }

  // La comanda se pudo cobrar o cambiar en otro aparato mientras esta ventana estaba abierta.
  function orderToPay(id) {
    const order = state.orders.find(o => o.id === id);
    if (!order) { closeModal(); toast('Esa comanda ya se ha cobrado o cancelado en otro aparato.', true); return null; }
    const pending = Number(order.remainingTotal ?? order.total);
    if (Math.abs(pending - Number($('#payPending')?.dataset.pending)) > 0.004) { payOrder(id); toast(`La cuenta ha cambiado en otro aparato: quedan ${money(pending)}. Revísala antes de cobrar.`, true); return null; }
    return order;
  }
  let modalOrderId = null;
  async function payOrder(orderId) {
    modalOrderId = orderId;
    const order = state.orders.find(item => item.id === orderId);
    if (!order) return;
    // Si ya se cobró una parte, se sigue dividiendo entre los mismos: si no, la segunda persona pagaría todo lo que queda.
    const already = Number(order.splitPaidCount || 0), pending = Number(order.remainingTotal ?? order.total);
    const parts = Math.max(already + 1, Number(state.paid.find(p => p.id === orderId && p.partial)?.parts) || 2);
    showModal(`<div class="modal-head"><div><h2>Cerrar cuenta</h2><p>${esc(order.tableId)} · ${esc(order.id.slice(-6).toUpperCase())}</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="cart-total"><span>Pendiente</span><span id="payPending" data-pending="${pending}">${money(pending)}</span></div><p class="panel-intro" style="margin-top:9px">Puedes cobrar el total o dividirlo en partes iguales. Los pagos parciales quedan registrados por separado; la cuenta solo se cierra al completar el importe.</p><div class="form-row"><div class="form-field"><label>Dividir entre</label><select id="splitCount">${[2,3,4,5,6].filter(n => n > already).map(n => `<option value="${n}"${n === parts ? ' selected' : ''}>${n} personas</option>`).join('')}</select></div><div class="form-field"><label>Importe por persona</label><input id="splitAmount" readonly value="${money(pending/Math.max(1,parts-already))}"></div></div><div class="modal-actions"><button class="btn" data-action="pay" data-id="${esc(orderId)}" data-method="Efectivo">Cobrar todo · efectivo</button><button class="btn" data-action="pay" data-id="${esc(orderId)}" data-method="Tarjeta · TPV externo">Cobrar todo · tarjeta</button><button class="btn btn-primary" data-action="split-pay" data-id="${esc(orderId)}" data-method="Efectivo">Cobrar parte · efectivo</button><button class="btn btn-primary" data-action="split-pay" data-id="${esc(orderId)}" data-method="Tarjeta · TPV externo">Cobrar parte · tarjeta</button></div>`);
  }

  async function createTable(formData) {
    const id = String(formData.id || '').trim().toUpperCase().replace(/\s+/g,'');
    const area = String(formData.area || 'Sala');
    if (!id || state.tables.some(table => table.id.toLowerCase() === id.toLowerCase())) { toast('Indica un código de mesa nuevo.', true); return; }
    const count = state.tables.filter(table => table.area === area).length;
    await commit({ type:'table.create', table:{ id, area, sort:count } });
    closeModal();
    toast(`Mesa ${id} añadida`);
  }

  async function handleAction(button) {
    const action = button.dataset.action;
    if (action === 'close-modal') leaveTable();
    else if (action === 'save-hardware') saveHardwareConfig();
    else if (action === 'save-fiscal') await saveFiscal();
    else if (action === 'print-invoice') { const inv=(state.invoices||[]).find(i=>i.numSerie===button.dataset.invoice); if(inv) await printInvoice(inv); }
    else if (action === 'aeat-flush') {
      try {
        const r=await fetch(`/api/verifactu/flush?shop=${encodeURIComponent(shop)}`,{method:'POST'}); const j=await r.json();
        if (j.state) { state=normalizeRemoteState(j.state); saveLocalState(); render(); }
        if (j.waitUntil) toast(`La AEAT pide esperar hasta las ${new Date(j.waitUntil).toLocaleTimeString('es-ES')}. Se enviará automáticamente.`);
        else toast(j.ok?`Enviados ${j.sent||0} registro(s) a la AEAT.`:`No se pudo enviar: ${j.error||'error'}`, !j.ok);
      } catch (_) { toast('Sin conexión: se enviará automáticamente más tarde.', true); }
    }
    else if (action === 'verify-chain') {
      try { const r=await fetch(`/api/verifactu/verify?shop=${encodeURIComponent(shop)}`); const j=await r.json(); toast(j.ok?`Cadena íntegra: ${j.count} registros verificados.`:`Cadena rota en ${j.at}. Contacta con soporte.`, !j.ok); }
      catch (_) { toast('No se pudo verificar la cadena (sin conexión).', true); }
    }
    else if (action === 'hub-sync') { try { const r=await fetch('/api/hub/sync',{method:'POST'}); const j=await r.json(); toast(j.cloud?.online?'Sincronizado con la nube.':`Sin conexión con la nube: ${j.cloud?.lastError||'revisa internet'}`, !j.cloud?.online); } catch(_) { toast('No hay conexión con el servidor del local.', true); } await refreshHubInfo(); renderHardware(); }
    else if (action === 'hub-config') await openHubConfig();
    else if (action === 'hub-import') showModal(`<div class="modal-head"><div><h2>Traer los datos de «${esc(hub?.anterior?.shop || '')}»</h2><p>La carta, las mesas, los cobros y las facturas que tenía este ordenador pasan a ${esc(venueName())}. Sustituyen a la carta y las mesas de ahora. La copia original se queda guardada.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="modal-actions"><button class="btn" data-action="close-modal">Seguir sin ellos</button><button class="btn btn-primary" data-action="hub-import-confirm">Traer los datos</button></div>`);
    else if (action === 'hub-import-confirm') await importPreviousShop();
    else if (action === 'hub-config-save') await saveHubConfig();
    else if (action === 'find-printers' && hub) await openPrinterFinder(button.dataset.kind);
    else if (action === 'find-printers') { saveDevicePrintSettings({ bridgeUrl:$('#dev-bridge-url')?.value.trim()||'http://127.0.0.1:9101', bridgeToken:$('#dev-bridge-token')?.value.trim()||'' }); await openPrinterFinder(button.dataset.kind); }
    else if (action === 'assign-printer') {
      const found = (window.__kzFound || [])[Number(button.dataset.index)]; if (!found) return;
      assignPrinter(button.dataset.station, button.dataset.kind === 'scan' ? { connection:'network', address:found.host, port:String(found.port||9100) } : { connection:'system', address:found.name, model:found.driver||'' });
    }
    else if (action === 'logo-pick') {
      const file = await pickFile('image/*');
      if (!file) return;
      try { pendingLogo = await imageToLogo(file); saveHardwareConfig(); toast('Logo listo. Pulsa "Probar impresión" para verlo en papel.'); }
      catch (_) { toast('No se pudo leer esa imagen. Prueba con un PNG o JPG.', true); }
    }
    else if (action === 'logo-clear') { pendingLogo = null; saveHardwareConfig(); }
    else if (action === 'drawer-test') { const ok=await openCashDrawer({reason:'prueba'}); if(ok) toast('Orden de apertura enviada al cajón.'); }
    else if (action === 'bridge-test') {
      const device={...getDevicePrintSettings(), bridgeUrl:$('#dev-bridge-url')?.value.trim()||'http://127.0.0.1:9101', bridgeToken:$('#dev-bridge-token')?.value.trim()||''};
      try { const r=await fetch(`${device.bridgeUrl.replace(/\/$/,'')}/status`,{headers:{'x-kouzina-token':device.bridgeToken}}); const j=await r.json().catch(()=>({})); if(!r.ok) throw new Error(j.error||`respuesta ${r.status}`); saveDevicePrintSettings({ bridgeUrl:device.bridgeUrl, bridgeToken:device.bridgeToken }); toast(`Print Bridge conectado (v${j.version||'?'}${j.features?.includes('system')?'':' · actualízalo para usar impresoras USB'}).`); }
      catch (error) { toast(`No se pudo conectar con el Print Bridge: ${error?.message||'sin respuesta'}.`, true); }
    }
    else if (action === 'paid-invoice') openPaidInvoice(button.dataset.id, button.dataset.day);
    else if (action === 'paid-invoice-confirm') {
      const cust = readCustomerInvoice();
      if (cust.error) { toast(cust.error, true); return; }
      if (offline) { toast('Sin conexión con el servidor no se puede emitir la factura.', true); return; }
      button.disabled = true;
      const result = await commit({ type:'invoice.fromPaid', paidId:button.dataset.id, customer:cust.customer, ...(button.dataset.day ? { day:button.dataset.day } : {}) });
      button.disabled = false;
      if (result.error) { toast(`No se pudo emitir la factura: ${result.serverError || result.error.message || 'error del servidor'}.`, true); return; }
      closeModal();
      toast(result.offline ? 'Sin conexión: la factura se emitirá al volver.' : result.invoices?.length ? `Factura ${result.invoices[0]} emitida.` : 'Factura emitida.');
    }
    else if (action === 'print-test') {
      if (button.dataset.station === 'cash') {
        const sample = { tableId:(state.tables || [])[0]?.id || 'B1', method:'Efectivo', paidAt:Date.now(), total:12, items:[{ name:'Café con leche', qty:2, lineTotal:3.6 }, { name:'Tostada con tomate y jamón ibérico', qty:1, lineTotal:4.2 }, { name:'Zumo de naranja natural', qty:1, lineTotal:4.2 }] };
        const ticket = saleReceipt({ ...receiptContext(), sale:sample });
        ticket.footer = ['*** TIQUE DE PRUEBA ***', ...ticket.footer];
        await printEscPos('cash', ticket); return;
      }
      await printEscPos(button.dataset.station, { logo:true, header:venueName(), subheader:'Prueba de impresión', lines:['Si lees esto en papel,', 'la impresora ya está conectada.', 'Tildes: áéíóú ñ Ñ ¿? ¡! · 12,50 €'], total:null, footer:new Date().toLocaleString('es-ES') });
    }
    else if (action === 'print-again' || action === 'print-discard') await answerPrinterNotice(action === 'print-discard');
    else if (action === 'print-order') {
      const order = state.orders.find(item => item.id === button.dataset.id);
      if (!order) { toast('No se encontró la comanda.', true); return; }
      await printEscPos('kitchen', kitchenTicketBytes(order));
    }
    else if (action === 'print-account') {
      const tableId = button.dataset.table;
      const orders = getOrdersForTable(tableId);
      if (!orders.length) { toast('Esta mesa no tiene cuentas pendientes.', true); return; }
      const discount = readDiscount();
      fillAccount(tableId);
      await printEscPos('cash', accountReceiptBytes(tableId, orders, discounted(tableTotal(tableId), discount), discount));
    }
    else if (action === 'add-table') openAddTable(button.dataset.area || 'Sala');
    else if (action === 'menu-item-new') openMenuItemEditor();
    else if (action === 'menu-item-edit') openMenuItemEditor(button.dataset.menuId);
    else if (action === 'menu-item-save') await saveMenuItemFromModal(button.dataset.menuId, Boolean(button.dataset.again));
    else if (action === 'menu-category-edit') openCategoryEditor(button.dataset.id);
    else if (action === 'menu-category-save' || action === 'menu-category-remove') await saveCategoryFromModal(button.dataset.id, action === 'menu-category-remove');
    else if (action === 'menu-item-remove') { const it = findMenuItem(button.dataset.menuId); if (it && confirm(`¿Eliminar «${it.name}» de la carta?`)) { const r = await commit({ type:'menu.item.remove', id:it.id }); if (r?.error) toast('No se pudo eliminar.', true); else { closeModal(); render(); toast('Producto eliminado'); } } }
    else if (action === 'save-new-table') await createTable({ id:$('#newTableId')?.value, area:$('#newTableArea')?.value });
    else if (action === 'pickup-kiosk') showModal(`<div class="modal-head"><div><h2>Tótem de recogida</h2><p>El cliente introduce el código corto de su pedido al llegar.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="form-field"><label for="pickupCodeInput">Código de recogida</label><input id="pickupCodeInput" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="Ej. 4821" required></div><div class="modal-actions"><button type="button" class="btn" data-action="close-modal">Cancelar</button><button type="button" class="btn btn-primary" data-action="confirm-pickup">Confirmar llegada</button></div>`);
    else if (action === 'show-qr') openQr(button.dataset.table || null);
    else if (action === 'show-qr-general') openQr(null);
    else if (action === 'delete-table') {
      const id = button.dataset.table;
      if (getOrdersForTable(id).length) { toast('No puedes eliminar una mesa con comandas activas.', true); return; }
      if (!tappedTwice(button, '¿Seguro? Toca otra vez para eliminarla')) return;
      const result = await commit({ type:'table.delete', id });
      if (result.error) { toast(`No se pudo eliminar: ${result.serverError || 'error del servidor'}`, true); return; }
      leaveTable(); toast(`Mesa ${id} eliminada`);
    }
    else if (action === 'pickup-arrived') { await commit({ type:'pickup.arrived', id:button.dataset.id }); closeModal(); toast('Llegada de recogida registrada'); }
    else if (action === 'confirm-pickup') {
      const code = String($('#pickupCodeInput')?.value || '').trim();
      const order = state.orders.find(item => item.pickupCode === code && item.status === 'ready');
      if (!order) { toast('No encontramos un pedido listo con ese código.', true); return; }
      await commit({ type:'pickup.arrived', id:order.id }); closeModal(); toast(`Llegada registrada para el pedido ${code}`);
    }
    else if (action === 'copy-qr') { try { await navigator.clipboard.writeText(button.dataset.url); toast('Enlace copiado'); } catch (_) { toast(button.dataset.url, true); } }
    else if (action === 'print-qr') window.print();
    else if (action === 'send-kitchen') { const pending=getOrdersForTable(button.dataset.table||activeTable).filter(order=>order.status==='new'); for(const order of pending) await commit({type:'order.status',id:order.id}); toast(pending.length?'Comandas enviadas a cocina':'No hay comandas pendientes'); renderTableOrderModal(); }
    else if (action === 'open-customer') { const target = new URL(location.href); target.search = `?shop=${encodeURIComponent(shop)}&pedido=1&mesa=${encodeURIComponent(button.dataset.table)}`; window.open(target.toString(), '_blank', 'noopener'); }
    else if (action === 'table-item-more') {
      // Otra unidad igual (mismos extras y precio). Si esa comanda ya está en cocina,
      // va en una comanda nueva para que cocina la vea.
      const order = state.orders.find(o => o.id === button.dataset.order), line = order?.items[Number(button.dataset.index)];
      if (!line || !activeTable) return;
      const unit = Math.round(Number(line.lineTotal || 0) / Math.max(1, Number(line.qty) || 1) * 100) / 100;
      const newId = crypto.randomUUID ? crypto.randomUUID() : `o-${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
      const result = await commit({ type:'table.item.add', tableId:activeTable, orderId:newId, item:{ itemId:line.itemId, name:line.name, qty:1, modifiers:line.modifiers || [], courses:line.courses || [], lineTotal:unit } });
      if (result.error) toast(`No se pudo añadir: ${result.serverError || result.error.message}`, true);
      if (staffTableMode) renderTableOrderModal();
    }
    else if (action === 'table-item-remove') {
      const result = await commit({ type:'table.item.remove', orderId:button.dataset.order, index:Number(button.dataset.index), key:button.dataset.key });
      if (result.error) toast(`No se pudo quitar: ${result.serverError || result.error.message}`, true);
      if (staffTableMode) renderTableOrderModal();
    }
    else if (action === 'table-cancel') {
      const tableId = button.dataset.table;
      if (!tappedTwice(button, '¿Seguro? Toca otra vez para borrar todo')) return;
      const result = await commit({ type:'table.cancel', tableId });
      if (result.error) { toast(`No se pudo cancelar: ${result.serverError || result.error.message}`, true); return; }
      toast(`Pedido de la mesa ${tableId} cancelado.`);
      renderTableOrderModal();
    }
    else if (action === 'back-to-table') { openTable(button.dataset.table); }
    else if (action === 'table-account') {
      const tableId=button.dataset.table;
      if(cart.length){
        const order={id:crypto.randomUUID?crypto.randomUUID():`o-${Date.now()}-${Math.random().toString(36).slice(2,8)}`,tableId,source:'staff',status:'new',pickupCode:null,pickupArrived:false,createdAt:Date.now(),cancelUntil:Date.now(),items:cart.map(item=>({itemId:item.itemId,name:item.name,qty:item.qty,modifiers:item.modifiers,courses:item.courses||[],lineTotal:item.total*item.qty,done:false})),total:cartTotal()};
        const result=await commit({type:'order.create',order});
        if (result.error) {
          toast(`No se pudo guardar el pedido de la mesa: ${result.serverError||result.error.message||'error del servidor'}. Vuelve a intentarlo antes de cobrar.`, true);
          return;
        }
        cart=[];selectedMods={};
      }
      openTableAccount(tableId);
    }
    else if (action === 'table-account-close') {
      const tableId = button.dataset.table;
      const orders = getOrdersForTable(tableId);
      if (!orders.length) { leaveTable(); toast(`La mesa ${tableId} ya se ha cobrado o cancelado en otro aparato.`, true); return; }
      const gross = tableTotal(tableId), courtesy = button.dataset.kind === 'courtesy';
      // Otro aparato ha añadido o quitado algo con esta ventana abierta: que quien cobra lo vea antes.
      if (Math.abs(gross - Number($('#accountLines').dataset.gross)) > 0.004) { fillAccount(tableId); toast(`La cuenta ha cambiado en otro aparato: ahora suma ${money(gross)}. Revísala antes de cobrar.`, true); return; }
      const discount = courtesy ? 0 : readDiscount(), total = discounted(gross, discount);
      if (courtesy && !tappedTwice(button, '¿Invitar a todo? Toca otra vez')) return;
      const method = courtesy ? 'Invitación / cortesía' : button.dataset.method;
      const invoiceRequested = Boolean($('#tableInvoice')?.checked) && !courtesy;
      const cust = courtesy ? { customer:null } : readCustomerInvoice();
      if (cust.error) { toast(cust.error, true); return; }
      if (cust.customer && offline) { toast('Sin conexión con el servidor no se puede emitir la factura. Cóbrala cuando vuelva la conexión.', true); return; }
      const result=await commit({type:'table.account.close', tableId, orderIds:orders.map(o=>o.id), gross, discountPercent:discount, total, method, courtesy, invoiceRequested, ...(cust.customer ? { customer:cust.customer } : {})});
      if (result.error) {
        toast(`No se pudo cerrar la cuenta: ${result.serverError||result.error.message||'error del servidor'}. La mesa sigue abierta.`, true);
        return;
      }
      const remaining=getOrdersForTable(tableId);
      if (remaining.length) {
        toast('El servidor no confirmó la liberación de la mesa. No se ha dado por cerrado el cobro.', true);
        return;
      }
      if (!courtesy && isCashMethod(method)) openCashDrawer({reason:`mesa ${tableId}`});
      closeModal(); staffTableMode=false; activeTable=null; cart=[]; selectedMods={}; render();
      toast(result.offline?'Cobro guardado en este dispositivo; pendiente de sincronizar.':(courtesy ? `Mesa ${tableId}: cortesía registrada` : `Cuenta de mesa ${tableId} cobrada · ${money(total)}`));
    }
    else if (action === 'go-kitchen') { closeModal(); staffTableMode=false; activeTable=null; setView('kitchen'); }
    else if (action === 'open-cart') openCart();
    else if (action === 'confirm-order') await confirmOrder();
    else if (action === 'call-waiter') {
      const call = { id:crypto.randomUUID ? crypto.randomUUID() : `c-${Date.now()}`, tableId:activeTable || 'Recogida', createdAt:Date.now() };
      await commit({ type:'call.create', call });
      toast('Aviso enviado al equipo');
    }
    else if (action === 'cancel-order') await cancelMyOrder(button.dataset.id);
    else if (action === 'my-order') { shownOrder = readMine().find(o => o.id === button.dataset.id) || null; render(); window.scrollTo(0, 0); }
    else if (action === 'new-order') { shownOrder = null; activeCategory = null; render(); window.scrollTo(0, 0); }
    else if (action === 'refresh') { await loadRemoteState(); toast('Vista actualizada'); }
    else if (action === 'save-inventory') {
      const inventory = state.inventory.map(item => { const field = $(`[data-inventory-date="${item.id}"]`); return { ...item, expiry:field ? field.value : item.expiry }; });
      await commit({ type:'inventory.update', inventory }); toast('Fechas guardadas');
    }
    else if (action === 'expense-create') {
      const amount=readNumber($('#expenseAmount')),concept=$('#expenseConcept')?.value.trim();
      if(!concept||amount<=0){toast('Indica un concepto y un importe válido.',true);return;}
      const receipt=$('#expenseReceipt').value,labels={invoice:'Factura',receipt:'Ticket / recibo',note:'Nota / comprobante simple',none:'Sin justificante'};
      const expense={id:crypto.randomUUID?crypto.randomUUID():`exp-${Date.now()}`,concept,amount:Math.round(amount*100)/100,date:$('#expenseDate').value||new Date().toISOString().slice(0,10),category:$('#expenseCategory').value,supplier:$('#expenseSupplier').value.trim(),method:$('#expenseMethod').value,receipt,receiptLabel:labels[receipt],note:$('#expenseNote').value.trim(),createdAt:Date.now()};
      const typed=['expenseConcept','expenseAmount','expenseSupplier','expenseNote'].map(id=>[id,document.getElementById(id).value]);
      for (const [id] of typed) document.getElementById(id).value='';
      const result=await commit({type:'expense.create',expense});
      if (result.error) {
        for (const [id,value] of typed) { const el=document.getElementById(id); if (el) el.value=value; }
        toast(`No se pudo registrar el gasto: ${result.serverError||'error del servidor'}.`,true); return;
      }
      toast('Gasto registrado'+(expense.method==='cash'?' · sale de la caja':''));
    }
    else if (action === 'save-replenishment') {
      const inventory=state.inventory.map(item=>({...item,avgWeeklyUse:readNumber($(`[data-stock-field="avgWeeklyUse"][data-id="${item.id}"]`)),supplier:$(`[data-stock-field="supplier"][data-id="${item.id}"]`)?.value.trim()||'',deliveryDays:Number($(`[data-stock-field="deliveryDays"][data-id="${item.id}"]`)?.value??7),alertDays:Number($(`[data-stock-field="alertDays"][data-id="${item.id}"]`)?.value??2)}));
      await commit({type:'inventory.update',inventory});toast('Alertas y parámetros de reposición guardados');
    }
        else if (action === 'inventory-add') openInventoryEditor();
    else if (button.dataset.editInventory) openInventoryEditor(button.dataset.editInventory);
    else if (action === 'recipe-edit') openRecipeEditor(button.dataset.menuId);
    else if (action === 'save-inventory-item') { const previous=state.inventory.find(i=>i.id===button.dataset.id)||{}; const item={...previous,id:button.dataset.id,name:$('#invName').value.trim(),kind:$('#invKind').value,quantity:readNumber($('#invQty')),unit:$('#invUnit').value.trim()||'unidades',expiry:$('#invExpiry').value,lot:$('#invLot')?.value.trim()||'',barcode:$('#invBarcode')?.value.trim()||'',ingredients:$('#invIngredients')?.value.trim()||'',allergens:detectAllergens($('#invIngredients')?.value||''),allergenVerified:$('#invAllergenVerified')?.checked===true,costPerUnit:readNumber($('#invCostPerUnit')),costUnit:$('#invCostUnit')?.value||$('#invUnit').value.trim()||'g',supplier:$('#invSupplier')?.value.trim()??previous.supplier??'',minStock:readNumber($('#invMinStock')),yieldPct:Number($('#invYield')?.value||100),opened:$('#invOpened').value,totalMl:readNumber($('#invTotalMl')),servingMl:readNumber($('#invServingMl'))||50,remainingMl:readNumber($('#invRemainingMl')),postOpenDays:Number($('#invOpenDays').value||0),menuItemId:$('#invMenuItem')?.value||'',consumptionMlPerSale:readNumber($('#invServingMl'))||50}; if(!item.name){toast('Añade un nombre de producto.',true);return;} const inventory=[...state.inventory.filter(i=>i.id!==item.id),item]; await commit({type:'inventory.update',inventory});closeModal();toast('Inventario actualizado'); }
    else if (action === 'inventory-scan') { $('#inventoryImage')?.click(); }
    else if (action === 'barcode-add') { const code=$('#barcodeInput')?.value.trim(); if(!code){toast('Introduce un código de barras.',true);return;} openInventoryEditor(null,{id:'barcode-'+Date.now(),name:'',kind:'food',unit:'unidades',quantity:1,expiry:'',lot:'',barcode:code}); }
    else if (action === 'generate-insights') await generateInsights();
    else if (action === 'split-pay') {
      const order = orderToPay(button.dataset.id); if (!order) return;
      const count = Number($('#splitCount')?.value || 2); const pending = Number(order.remainingTotal ?? order.total);
      const already=Number(order.splitPaidCount||0); const amount = Math.round((pending/Math.max(1,count-already))*100)/100;
      const result=await commit({type:'order.pay.partial', id:order.id, amount, method:button.dataset.method, splitCount:count, part:already+1});
      if (result.error) { toast(`No se pudo registrar el pago: ${result.serverError||result.error.message||'error del servidor'}.`, true); return; }
      if (isCashMethod(button.dataset.method)) openCashDrawer({reason:'pago parcial'});
      closeModal(); toast(`Pago parcial de ${money(amount)} registrado`);
    }
  }

  // Los 14 de declaración obligatoria: id, nombre legal, palabras que los delatan y nombre corto.
  const EU_ALLERGENS = [
    ['gluten','Cereales con gluten',['trigo','cebada','centeno','avena','espelta','kamut','gluten'],'Gluten'],
    ['crustaceans','Crustáceos',['crustáceo','gamba','langostino','cangrejo','bogavante','camarón'],'Crustáceos'],
    ['eggs','Huevos',['huevo','clara de huevo','yema'],'Huevos'],
    ['fish','Pescado',['pescado','anchoa','atún','bacalao','salmón','merluza'],'Pescado'],
    ['peanuts','Cacahuetes',['cacahuete','maní'],'Cacahuetes'],
    ['soy','Soja',['soja','soya','lecitina de soja'],'Soja'],
    ['milk','Leche y derivados (incluida lactosa)',['leche','lactosa','suero lácteo','caseína','mantequilla','nata','queso','yogur'],'Lácteos'],
    ['nuts','Frutos de cáscara',['almendra','avellana','nuez','anacardo','pistacho','nuez de macadamia','pacana','coquito'],'Frutos secos'],
    ['celery','Apio',['apio'],'Apio'],
    ['mustard','Mostaza',['mostaza'],'Mostaza'],
    ['sesame','Sésamo',['sésamo','ajonjolí'],'Sésamo'],
    ['sulphites','Dióxido de azufre y sulfitos',['sulfito','dióxido de azufre','e220','e221','e222','e223','e224','e225','e226','e227','e228'],'Sulfitos'],
    ['lupin','Altramuces',['altramuz','altramuces'],'Altramuces'],
    ['molluscs','Moluscos',['molusco','mejillón','ostra','calamar','pulpo','berberecho','vieira'],'Moluscos']
  ];
  function detectAllergens(ingredients='') {
    const text=String(ingredients||'').toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g,'');
    return EU_ALLERGENS.filter(([, ,terms])=>terms.some(term=>text.includes(term.normalize('NFD').replace(/[̀-ͯ]/g,'')))).map(([id,label])=>({id,label,source:'ingredients_text'}));
  }
  function allergenLabels(items=[]) {
    const ids=new Set(items.map(a=>typeof a==='string'?a:(a.id||a.label)).filter(Boolean));
    return [...EU_ALLERGENS.filter(([id,label])=>ids.delete(id)||ids.delete(label)).map(([id,label,,short])=>({id,label,short})),...[...ids].map(id=>({id,label:id,short:id}))];
  }

  function openInventoryEditor(id=null, draft=null) {
    const item = draft || state.inventory.find(i=>i.id===id) || {id:`inv-${Date.now()}`,name:'',kind:'food',unit:'unidades',quantity:0,expiry:'',opened:'',postOpenDays:0,avgPerDay:0};
    showModal(`<div class="modal-head"><div><h2>Revisar producto</h2><p>Confirma o corrige los datos antes de guardar.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="form-field"><label>Nombre</label><input id="invName" value="${esc(item.name)}"></div><div class="form-row"><div class="form-field"><label>Tipo</label><select id="invKind"><option value="food" ${item.kind!=='bottle'?'selected':''}>Alimento / bebida</option><option value="bottle" ${item.kind==='bottle'?'selected':''}>Botella</option></select></div><div class="form-field"><label>Cantidad</label><input id="invQty" inputmode="decimal" autocomplete="off" value="${numberText(item.quantity)}"></div></div><div class="form-row"><div class="form-field"><label>Unidad</label><input id="invUnit" value="${esc(item.unit??'')}"></div><div class="form-field"><label>Caducidad</label><input id="invExpiry" type="date" value="${esc(item.expiry||'')}"></div></div><div class="form-row"><div class="form-field"><label>Lote</label><input id="invLot" value="${esc(item.lot||'')}" placeholder="Número de lote"></div><div class="form-field"><label>Código de barras</label><input id="invBarcode" inputmode="numeric" value="${esc(item.barcode||'')}" placeholder="EAN / UPC"></div></div><div class="form-row"><div class="form-field"><label>Volumen total (ml) · botellas</label><input id="invTotalMl" inputmode="decimal" autocomplete="off" value="${numberText(item.totalMl)}"></div><div class="form-field"><label>Ración estándar (ml)</label><input id="invServingMl" inputmode="decimal" autocomplete="off" value="${numberText(item.servingMl)}"></div></div><div class="form-row"><div class="form-field"><label>Fecha de apertura</label><input id="invOpened" type="date" value="${esc(item.opened||'')}"></div><div class="form-field"><label>Volumen restante (ml)</label><input id="invRemainingMl" inputmode="decimal" autocomplete="off" value="${numberText(item.remainingMl??item.totalMl)}"></div><div class="form-field"><label>Frescura tras apertura (días)</label><input id="invOpenDays" type="number" value="${Number(item.postOpenDays||0)}"></div></div><div class="form-row"><div class="form-field"><label>Coste por unidad base (€)</label><input id="invCostPerUnit" inputmode="decimal" autocomplete="off" value="${numberText(item.costPerUnit)}" placeholder="€/kg, €/L o €/unidad"></div><div class="form-field"><label>Unidad del coste</label><select id="invCostUnit"><option value="g" ${(item.costUnit||'g')==='g'?'selected':''}>€/g</option><option value="kg" ${item.costUnit==='kg'?'selected':''}>€/kg</option><option value="ml" ${item.costUnit==='ml'?'selected':''}>€/ml</option><option value="l" ${item.costUnit==='l'?'selected':''}>€/L</option><option value="unidad" ${item.costUnit==='unidad'?'selected':''}>€/unidad</option></select></div></div><div class="form-row"><div class="form-field"><label>Proveedor habitual</label><input id="invSupplier" list="invSupplierList" value="${esc(item.supplier||'')}"><datalist id="invSupplierList">${[...new Set([...(state.suppliers||[]).map(x=>x.name),...state.inventory.map(x=>x.supplier).filter(Boolean)])].map(n=>`<option value="${esc(n)}">`).join('')}</datalist></div><div class="form-field"><label>Stock mínimo</label><input id="invMinStock" inputmode="decimal" autocomplete="off" value="${numberText(item.minStock||'')}"></div><div class="form-field"><label>Rendimiento (%) ⓘ</label><input id="invYield" type="number" min="1" max="100" value="${Number(item.yieldPct)||100}" title="Parte aprovechable tras limpiar, pelar o cocinar. Ej. patata pelada 80 %"></div></div><div class="form-field"><label>Ingredientes (texto de la etiqueta)</label><textarea id="invIngredients" rows="4" placeholder="Ingredientes declarados en el envase…">${esc(item.ingredients||'')}</textarea><small>La IA puede transcribirlos; revisa siempre la etiqueta original.</small></div><div class="form-field"><label>Alérgenos detectados · 14 alérgenos de declaración obligatoria UE</label><div id="invAllergens" class="inline-note">${allergenLabels(item.allergens?.length?item.allergens:detectAllergens(item.ingredients)).length?allergenLabels(item.allergens?.length?item.allergens:detectAllergens(item.ingredients)).map(x=>esc(x.label)).join(' · '):'No detectados en el texto. Esto no confirma ausencia de alérgenos.'}</div><label class="check-row"><input id="invAllergenVerified" type="checkbox" ${item.allergenVerified?'checked':''}> He contrastado ingredientes y advertencias de trazas con la etiqueta original.</label><small>Solo las fichas revisadas se mostrarán como información confirmada en la carta.</small></div><div class="form-field"><label>Producto de carta asociado (descuento automático al cobrar)</label><select id="invMenuItem"><option value="">Sin asociación</option>${state.menu.flatMap(c=>c.items).map(m=>`<option value="${esc(m.id)}" ${item.menuItemId===m.id?'selected':''}>${esc(m.name)}</option>`).join('')}</select></div>${item.rawText?`<div class="form-field"><label>Lectura original de la IA · revisar manualmente</label><div class="inline-note" style="white-space:pre-wrap;max-height:150px;overflow:auto">${esc(item.rawText)}</div></div>`:''}<div class="modal-actions"><button class="btn" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="save-inventory-item" data-id="${esc(item.id)}">Guardar producto</button></div>`);
  }

  async function readBarcodeFromImage(file) {
    if (!('BarcodeDetector' in window) || !window.createImageBitmap) return '';
    try {
      const detector = new BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e']});
      const bitmap = await createImageBitmap(file);
      const codes = await detector.detect(bitmap);
      bitmap.close?.();
      return codes[0]?.rawValue || '';
    } catch (_) { return ''; }
  }

  async function scanInventoryImage(file, task) {
    if(file.size>5*1024*1024){toast('La imagen supera 5 MB.',true);return;}
    const result=$('#scanResult'); if(result){result.hidden=false;result.innerHTML='<div class="inline-note">Analizando imagen con OCR + VLM…</div>';}
    try {
      const base64=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=reject;r.readAsDataURL(file);});
      const response=await fetch(`/api/ai/inventory?shop=${encodeURIComponent(shop)}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({image:base64,mimeType:file.type||'image/jpeg',task})});
      const data=await response.json(); if(!response.ok) throw new Error(data.error||'No se pudo analizar la imagen');
      const d=data.result||{};
      if(d.confidence==='needs_review' && result){result.innerHTML=`<div class="inline-note">La IA no pudo separar todos los campos. Revisa la lectura antes de guardar: ${esc(d.notes||'No se obtuvo texto legible.')}</div>`;}
      const barcode=d.barcode||await readBarcodeFromImage(file);
      openInventoryEditor(null,{id:`scan-${Date.now()}`,name:d.name||d.product||'',kind:task==='bottle'?'bottle':'food',unit:d.unit||'',quantity:d.quantity??'',expiry:d.expiry||'',totalMl:d.totalMl??'',servingMl:'',remainingMl:d.remainingMl??d.estimatedRemainingMl??'',postOpenDays:d.postOpenDays??'',lot:d.lot||'',ingredients:d.ingredients||'',allergens:detectAllergens(d.ingredients||''),rawText:d.rawText||d.notes||'',barcode});
      toast('Lectura recibida. Revisa los campos y el texto original antes de guardar.');
    } catch(e){if(result)result.innerHTML=`<div class="inline-note">${esc(e.message)}. Comprueba la configuración de Workers AI y vuelve a intentarlo.</div>`;toast(e.message,true);}
  }

  async function generateInsights(){
    const box=$('#insightsResult'); if(box)box.innerHTML='<div class="inline-note">Analizando caducidades, existencias y ventas…</div>';
    try{const response=await fetch(`/api/ai/insights?shop=${encodeURIComponent(shop)}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({inventory:state.inventory,paid:state.paid,orders:state.orders,menu:state.menu})});const data=await response.json();if(!response.ok)throw new Error(data.error||'IA no disponible');const text=data.insights||data.result?.text||'No se han generado recomendaciones.';if(box)box.innerHTML=`<div class="insight-card">${esc(text).replace(/\n/g,'<br>')}</div>`;}catch(e){if(box)box.innerHTML=`<div class="inline-note">${esc(e.message)}. Configura Workers AI para habilitar Insights.</div>`;}
  }

  // Un doble toque no repite la acción: mientras se hace, ese botón no responde (quince segundos
  // como mucho). Los de añadir y quitar productos sí, que se tocan varias veces seguidas.
  const doing = new Map();
  document.addEventListener('click', async event => {
    const target = event.target.closest('button');
    if (!target) {
      // Tocar fuera cierra la ventana, salvo que haya algo escrito o el toque empezara dentro (al seleccionar texto).
      if (event.target.classList.contains('modal-backdrop') && pressedOn === event.target && !isEdited(event.target)) leaveTable();
      return;
    }
    const key = target.dataset.addItem || /^table-item-/.test(target.dataset.action || '') ? null : JSON.stringify(target.dataset);
    if (key && Date.now() - (doing.get(key) || 0) < 15000) return;
    if (key) doing.set(key, Date.now());
    try { await onButton(target); }
    catch (error) { if (!(error instanceof BadNumber)) throw error; toast(error.message, true); error.field.focus(); }
    finally { doing.delete(key); }
  });
  async function onButton(target) {
    if (target.dataset.action?.startsWith('recipe-') && recipeActions(target)) return;
    if (target.dataset.action?.startsWith('buy-') && await buyActions(target)) return;
    if (target.dataset.action?.startsWith('caja-') && await window.KouzinaVentas?.handle(target)) return;
    if (target.dataset.action?.startsWith('res-') && await window.KouzinaReservas?.handle(target)) return;
    if (target.dataset.action?.startsWith('loy-') && await window.KouzinaLoyalty?.handle(target)) return;
    if ((target.dataset.action?.startsWith('media-') || target.dataset.action?.startsWith('reels-')) && await mediaActions(target)) return;
    if (/^(menu-extras|extras-|special-extra)/.test(target.dataset.action || '') && await extrasActions(target)) return;
    if (target.dataset.edition) { edition = target.dataset.edition; view = 'salon'; updateHeader(); render(); return; }
    if (target.dataset.view) { setView(target.dataset.view); return; }
    if (target.dataset.category) { activeCategory = target.dataset.category; if(staffTableMode) renderTableOrderModal(); else render(); return; }
    if(target.dataset.action==='package-edit'){openPackageEditor(target.dataset.menuId);return;}
    if (target.dataset.modifier) {
      const list = selectedMods[target.dataset.item] || [];
      selectedMods[target.dataset.item] = list.includes(target.dataset.modifier) ? list.filter(id => id !== target.dataset.modifier) : [...list, target.dataset.modifier];
      if (staffTableMode) renderTableOrderModal(); else renderCustomerOrder(); return;
    }
    if (target.dataset.addItem) { addItem(target.dataset.addItem); return; }
    if (target.dataset.table && !target.dataset.action) { openTable(target.dataset.table); return; }
    if (target.dataset.menuToggle) { await commit({ type:'menu.toggle', id:target.dataset.menuToggle }); toast('Disponibilidad actualizada'); return; }
    if (target.dataset.menuInstantToggle) { await commit({ type:'menu.instant.toggle', id:target.dataset.menuInstantToggle }); toast('Pago inmediato actualizado'); return; }
    if (target.dataset.settingsToggle) { const key=target.dataset.settingsToggle; await commit({ type:'settings.update', patch:{ [key]: !(state.settings?.[key]) } }); toast('Ajuste guardado'); return; }
    if (target.dataset.orderStatus) { await commit({ type:'order.status', id:target.dataset.orderStatus }); toast('Comanda aceptada'); return; }
    if (target.dataset.payOrder) { payOrder(target.dataset.payOrder); return; }
    if (target.dataset.orderItem !== undefined) {
      await commit({ type:'order.item', id:target.dataset.orderItem, index:Number(target.dataset.index), done:target.checked });
      if (state.orders.find(order => order.id === target.dataset.orderItem)?.status === 'ready') toast('Pedido listo para cobrar');
      return;
    }
    if (target.dataset.dismissCall) { await commit({ type:'call.dismiss', id:target.dataset.dismissCall }); return; }
    if (target.dataset.cartRemove !== undefined) { cart.splice(Number(target.dataset.cartRemove),1); if(staffTableMode) renderTableOrderModal(); else { closeModal(); renderCustomerOrder(); if(cart.length) openCart(); } return; }
    // Cobro de una comanda suelta. La cuenta de mesa (table-account-close) y el pago dividido tienen su propio manejador.
    if (target.dataset.method && target.dataset.id && (!target.dataset.action || target.dataset.action === 'pay')) {
      if (!orderToPay(target.dataset.id)) return;
      const result=await commit({ type:'order.pay', id:target.dataset.id, method:target.dataset.method });
      if (result.error) { toast(`No se pudo registrar el cobro: ${result.serverError||result.error.message||'error del servidor'}.`, true); return; }
      if (isCashMethod(target.dataset.method)) openCashDrawer({reason:'cobro'});
      closeModal(); toast('Cobro registrado'); return;
    }
    if(target.dataset.action==='package-add-course'){addPackageCourseField();return;}
    if(target.dataset.action==='package-save'){await savePackageEditor();return;}
    if (target.dataset.action) { await handleAction(target); return; }
  }

  document.addEventListener('change', async event => {const sel=event.target.closest('[data-package-course]');if(sel){const itemId=sel.dataset.packageItem,courseId=sel.dataset.packageCourse;packageSelections[itemId]=packageSelections[itemId]||{};if(sel.value)packageSelections[itemId][courseId]=sel.value;else delete packageSelections[itemId][courseId];if(staffTableMode)renderTableOrderModal();else renderCustomerOrder();return;}
    const input = event.target;
    if (input.id === 'splitCount') { const order = state.orders.find(o=>o.id===modalOrderId); if(order) $('#splitAmount').value=money((Number(order.remainingTotal ?? order.total))/Math.max(1,Number(input.value)-Number(order.splitPaidCount||0))); }
    if (input.id === 'inventoryImage' || input.id === 'bottleImage') { if(input.files?.[0]) await scanInventoryImage(input.files[0], input.id==='bottleImage'?'bottle':'invoice'); }
    if (input.matches('[data-edit-inventory]')) openInventoryEditor(input.dataset.editInventory);
    if (input.matches('[data-order-item]')) {
      await commit({ type:'order.item', id:input.dataset.orderItem, index:Number(input.dataset.index), done:input.checked });
      if (state.orders.find(order => order.id === input.dataset.orderItem)?.status === 'ready') toast('Pedido listo para cobrar');
    }
  });

  window.addEventListener('online', async () => { setConnection(true); await loadRemoteState(); await syncQueue(); toast('Conexión recuperada'); });
  window.addEventListener('offline', () => { setConnection(false); toast('Trabajando sin conexión', true); });
  window.addEventListener('focus', () => { if (navigator.onLine) loadRemoteState(); });

  // Demo-only visual login for the protected staging Worker. This is NOT real authentication.
  const demoLoginRequired = !loyaltyMode && location.hostname.startsWith('kouzina-hub-mvp-staging.')
    && sessionStorage.getItem('kouzina-demo-admin') !== '1';

  function renderDemoLogin() {
    $('#topbar').hidden = true;
    $('#appFooter').hidden = true;
    $('#main').innerHTML = `
      <section style="min-height:72vh;display:grid;place-items:center;padding:28px 16px">
        <form id="demoAdminLogin" style="width:min(100%,420px);background:var(--panel,#fff);border:1px solid var(--line,#e5e7eb);border-radius:22px;padding:32px;box-shadow:0 18px 60px rgba(0,0,0,.10)">
          <div style="font-size:12px;font-weight:800;letter-spacing:.16em;color:var(--muted);margin-bottom:12px">KOUZINA HUB · STAGING DEMO</div>
          <h1 style="margin:0 0 8px;font-size:28px">Bienvenida</h1>
          <p style="color:var(--muted);margin:0 0 24px">Accede al panel de administración para la demostración.</p>
          <label for="demoUsername" style="display:block;font-weight:650;margin:0 0 7px">Usuario</label>
          <input id="demoUsername" name="username" autocomplete="username" required value="admin" style="width:100%;box-sizing:border-box;margin-bottom:16px">
          <label for="demoPassword" style="display:block;font-weight:650;margin:0 0 7px">Contraseña</label>
          <input id="demoPassword" name="password" type="password" autocomplete="current-password" required placeholder="Introduce la contraseña" style="width:100%;box-sizing:border-box;margin-bottom:18px">
          <p id="demoLoginError" role="alert" style="color:#b42318;min-height:20px;margin:0 0 12px"></p>
          <button class="btn btn-primary" type="submit" style="width:100%">Entrar al panel</button>
          <p style="font-size:12px;color:var(--muted);margin:18px 0 0">Acceso temporal de demostración. No utilizar con datos reales.</p>
        </form>
      </section>`;
  }

  document.addEventListener('submit', event => {
    if (event.target.id !== 'demoAdminLogin') return;
    event.preventDefault();
    const username = $('#demoUsername').value.trim();
    const password = $('#demoPassword').value;
    if (username !== 'admin' || password !== 'admin123') {
      $('#demoLoginError').textContent = 'Usuario o contraseña incorrectos.';
      return;
    }
    sessionStorage.setItem('kouzina-demo-admin', '1');
    $('#topbar').hidden = false;
    $('#appFooter').hidden = false;
    edition = 'owner';
    view = 'owner';
    updateHeader();
    render();
    loadRemoteState();
  });

  window.KouzinaLoyalty?.init({ shop, getState:() => state, toast, showModal, closeModal, esc, base:() => (hub?.cloudUrl || location.origin).replace(/\/$/, '') });
  if (!customerMode) window.KouzinaReservas?.init({ shop, getState:() => state, toast, showModal, closeModal, esc, currentView:() => view, setView, subnav:renderSubnav, openTable,
    // tabs: han aparecido o desaparecido las pestañas. Nunca se repinta encima del acceso ni de un formulario.
    repaint:(tabs = false) => { if ($('#appFooter')?.hidden) return; if (tabs) updateHeader(); if (['salon', 'reservas'].includes(view)) render(); if (staffTableMode && $('#modalRoot .modal')) renderTableOrderModal(); } });
  if (!customerMode) window.KouzinaVentas?.init({ shop, getState:() => state, applyState:remote => { state = normalizeRemoteState(remote); saveLocalState(); render(); }, toast, showModal, closeModal, esc, money, currentView:() => view,
    isHub:() => Boolean(hub), hardware:getHardwareConfig, queued:queuedPayments, refused:refusedPayments, clearRefused:() => setRefusedPayments([]), venue:venueName, invoiceButton:paidInvoiceButton,
    print:ticket => sendToStation('cash', ticket, { interactive:true }), openDrawer:openCashDrawer });
  if (demoLoginRequired) renderDemoLogin();
  else {
    if (location.hostname.startsWith('kouzina-hub-mvp-staging.')) {
      edition = 'owner';
      view = 'owner';
    }
    updateHeader();
    // Un local recién instalado espera a sus datos: si no, se vería un instante la demostración.
    if (!PERFIL || localStorage.getItem(storageKey)) render();
    detectHub().finally(loadRemoteState);
  }
  setInterval(refreshHubInfo, 15000);
  setInterval(retryConnection, 5000);
})();
