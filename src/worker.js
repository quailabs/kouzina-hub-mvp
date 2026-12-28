import { AEAT_ENDPOINTS, buildSubmission, registroAltaFirmable, parseResponse, lineStatus, MAX_RECORDS_PER_SUBMISSION, INITIAL_WAIT_SECONDS } from './aeat.js';
import { serveMedia, handleMedia, startVideoJob, pollVideoJob, sanitizeMediaPatch, DEFAULT_DAILY_AI_VIDEOS } from './media.js';
import { priceChanges, sanitizeSupplier, sanitizeLines, orderTotal, compareDelivery, claimMessage, sanitizeDeliveryLines, slugId, convertQty, costOfQty, recipeConsumption, WASTE_REASONS } from './purchasing.js';
import { handleWhatsApp, handleAssistantTest } from './assistant.js';
import { backofficeSummary } from './zina.js';
import { aiComplete, parseJsonLoose, loadAiConfig, saveAiConfig, sanitizeAiConfig, publicAiConfig } from './ai.js';
import { handleLoyalty, isPublicLoyaltyPath } from './loyalty.js';
import { LovableLink } from './lovable-link.js';
import { Caja, paidDetail } from './caja.js';
import { normalizeFiscal, fiscalProblems, nifValid, buildInvoiceLines, createSimplifiedInvoice, verifyChain, defaultFiscal, normalizeCustomer, SYSTEM_INFO } from './verifactu.js';
import { DEMO_MENU, DEMO_TABLES, DEMO_INVENTORY } from './demo.js';
import { hubKeyValid } from './hub-key.js';
import { createEvent, eventXml, verifyEventChain, modeChangeProblem, summaryText, exportDocument, madridYear, SUMMARY_EVERY_MS } from './sif.js';
// `seed`: carta, mesas, ajustes y datos fiscales con los que arranca un cliente de la
// fábrica (los pone Kouzina Local desde su perfil). Sin él, el local de demostración.
function initialState(seed = {}) {
  const demo = { menu:DEMO_MENU, tables:DEMO_TABLES, orders:[], paid:[], calls:[], inventory:DEMO_INVENTORY, recipes:[], expenses:[], invoices:[], invoiceCounters:{}, vfLast:null, updatedAt:Date.now() };
  return structuredClone({ ...demo, ...seed, settings:{ instantPaymentAll:true, ...seed.settings }, fiscal:{ ...defaultFiscal(), ...seed.fiscal } });
}
// Instant payment: a menu item (or the whole menu, via settings.instantPaymentAll) can skip the
// kitchen entirely and go straight to the "Listos para cobrar" list. Shared logic so the server
// (here) and the client's offline mirror (public/app.js) never disagree on which orders qualify.
function isInstantMenuItem(state, itemId) {
  if (state.settings?.instantPaymentAll === true) return true;
  for (const cat of state.menu) { const found = cat.items.find(item => item.id === itemId); if (found) return found.instantPayment === true; }
  return false;
}
function allItemsInstant(state, items) {
  return Array.isArray(items) && items.length > 0 && items.every(item => isInstantMenuItem(state, item.itemId));
}
const HUB_LOCAL_ONLY = new Set(['order.pay','order.pay.partial','table.account.close','fiscal.update','invoice.fromPaid','cash.float','cash.move','cash.move.void','cash.drawer','cash.close']);
// El cliente puede cancelar su pedido durante 45 s. El margen cubre lo que tarda el
// ordenador del local en recoger de la web el pedido y la cancelación (cada 5 s).
const CANCEL_MS = 45000, CANCEL_MARGIN_MS = 15000;
const CONFIG_RETRY_MS = 10 * 60000;
const SALES_DAYS = 32; // lo que miran Zina, los márgenes y el asistente: 30 días o el mes en curso
const shopOf = url => (url.searchParams.get('shop') || 'el-rincon').toLowerCase().replace(/[^a-z0-9-]/g,'').slice(0,60) || 'el-rincon';
const round2 = n => Math.round(Number(n) * 100) / 100;
function sanitizeOrderItem(item) {
  const qty = Math.max(1, Math.min(50, Number(item.qty) || 1));
  return { itemId:String(item.itemId || '').slice(0,80), name:String(item.name || '').slice(0,120), qty,
    modifiers:Array.isArray(item.modifiers) ? item.modifiers.slice(0,20).map(x => String(x).slice(0,160)) : [],
    courses:Array.isArray(item.courses) ? item.courses.slice(0,12).map(c => ({ courseId:String(c.courseId||'').slice(0,80), courseName:String(c.courseName||'').slice(0,80), optionId:String(c.optionId||'').slice(0,80), optionName:String(c.optionName||'').slice(0,120), supplement:Math.max(0, Number(c.supplement) || 0) })) : [],
    lineTotal:Math.max(0, Math.min(100000, round2(Number(item.lineTotal) || 0))), done:false };
}
function lineKey(line) { return JSON.stringify([line.itemId, line.modifiers || [], (line.courses || []).map(c => c.optionId)]); }
// Los 14 alérgenos de declaración obligatoria (Reglamento UE 1169/2011), en su orden.
const ALLERGENS = ['gluten','crustaceans','eggs','fish','peanuts','soy','milk','nuts','celery','mustard','sesame','sulphites','lupin','molluscs'];
// «Vinos», «vinos » y «VINOS» son la misma categoría.
const plainName = value => String(value || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
// Alta, edición y baja de productos de la carta (también sin internet).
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
  // Lista: lo que lleva ([] = ninguno). null: sin revisar. Si no viene, se queda como estaba.
  if (Array.isArray(action.allergens)) item.allergens = ALLERGENS.filter(id => action.allergens.includes(id));
  else if (action.allergens === null) delete item.allergens;
  return null;
}
function saveCategory(menu, action) {
  const cat = menu.find(c => c.id === action.id), name = String(action.name || '').trim().slice(0, 40), icon = String(action.icon || '').trim().slice(0, 12);
  if (!cat) return 'esa categoría ya no existe';
  if (!name) return 'Invalid name';
  if (menu.some(c => c !== cat && plainName(c.name) === plainName(name))) return 'Ya hay otra categoría con ese nombre';
  cat.name = name; if (icon) cat.icon = icon;
  return null;
}
function removeCategory(menu, id) {
  const at = menu.findIndex(c => c.id === id);
  if (at < 0) return null;
  if (menu[at].items?.length) return 'La categoría todavía tiene productos';
  menu.splice(at, 1);
  return null;
}
function removeMenuItem(menu, id) {
  for (const c of menu) { const before = c.items.length; c.items = c.items.filter(i => i.id !== id); if (c.items.length !== before) return null; }
  return 'ese plato ya no está en la carta';
}
function paidItemsSummary(orders) {
  return orders.flatMap(o => (o.items || []).map(i => ({ itemId:i.itemId, name:String(i.name || '').slice(0,120), qty:Number(i.qty) || 1, lineTotal:round2(i.lineTotal || 0) }))).slice(0, 80);
}
function json(data, status=200) {
  return new Response(JSON.stringify(data), { status, headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'} });
}

// Kouzina Local solo llama a la sincronización y a la tarjeta de fidelidad de su local.
async function isLocalServer(request, env, url) {
  return /^\/api\/(hub|loyalty)\//.test(url.pathname) && hubKeyValid(request.headers.get('x-kouzina-hub'), env.KOUZINA_HUB_SECRET, shopOf(url));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // El webhook de WhatsApp lo llama Meta (sin la contraseña de staging); va firmado y se verifica dentro.
    // La tarjeta de fidelidad es pública para los clientes (ver isPublicLoyaltyPath).
    // El servidor de cada local entra con su clave: su ejecutable no lleva la contraseña de staging.
    if (env.STAGING_PROTECTED === 'true' && url.pathname !== '/api/whatsapp/webhook' && !isPublicLoyaltyPath(url.pathname) && !(await isLocalServer(request, env, url))) {
      const password = env.STAGING_PASSWORD;
      if (!password) return new Response('Staging protection is not configured.', {status:503,headers:{'cache-control':'no-store'}});
      const expected = 'Basic ' + btoa((env.STAGING_USER || 'kouzina-staging') + ':' + password);
      if (request.headers.get('authorization') !== expected) {
        return new Response('Acceso restringido · Kouzina Hub Staging', {
          status:401,
          headers:{'www-authenticate':'Basic realm="Kouzina Hub Staging", charset="UTF-8"','cache-control':'no-store','content-type':'text/plain; charset=utf-8'}
        });
      }
    }
    if (url.pathname.startsWith('/media/')) return serveMedia(request, env);
    // Apple Wallet: webServiceURL = <origen>/wallet/<shop>/ → /wallet/<shop>/v1/...
    const walletMatch = /^\/wallet\/([a-z0-9-]{1,60})\/v1\//.exec(url.pathname);
    if (walletMatch) return env.RESTAURANT_ROOM.get(env.RESTAURANT_ROOM.idFromName(walletMatch[1])).fetch(request);
    if (url.pathname.startsWith('/api/')) {
      const shop = shopOf(url);
      const id = env.RESTAURANT_ROOM.idFromName(shop);
      const room = env.RESTAURANT_ROOM.get(id);
      if (url.pathname === '/api/media') return handleMedia(request, env, room, shop);
      if (url.pathname === '/api/whatsapp/webhook') return handleWhatsApp(request, env, ctx, (name) => env.RESTAURANT_ROOM.get(env.RESTAURANT_ROOM.idFromName(name)), shop);
      if (url.pathname === '/api/assistant/test' && request.method === 'POST') return handleAssistantTest(request, env, room);
      if (url.pathname === '/api/ai/video' && request.method === 'POST') return startVideoJob(request, env, room, shop);
      if (url.pathname === '/api/ai/video/status' && request.method === 'GET') return pollVideoJob(request, env, room, shop);
      return room.fetch(request);
    }
    return env.ASSETS.fetch(request);
  }
};

async function handleInsights(request, env, cfg) {
  const body = await request.json().catch(()=>({}));
  const prompt = `Eres un asesor de operaciones de hostelería. Analiza estos datos y devuelve recomendaciones breves en español, separadas en: 1) caducidades/merma, 2) compra próxima, 3) productos a promocionar, 4) alertas de inventario/botellas. No inventes datos ni afirmes que una caducidad legal cambia por abrir un envase. Distingue estimaciones de hechos. Nunca ejecutes acciones. Datos: ${JSON.stringify({inventory:body.inventory||[],paid:(body.paid||[]).slice(0,100),orders:(body.orders||[]).slice(0,100),menu:body.menu||[]}).slice(0,18000)}`;
  try { const out=await aiComplete({cfg,env,system:'Eres un asesor de operaciones de hostelería en España.',text:prompt,maxTokens:1500}); return json({insights:out.text,model:out.model}); }
  catch(e){return json({error:`No se pudo generar Insights: ${e.message}`},502);}
}

// Zina redacta un análisis a partir de las recomendaciones calculadas (no inventa cifras).
async function handleZinaAnalysis(state, env, cfg) {
  const s = backofficeSummary(state);
  const data = { restaurante: state.fiscal?.tradeName || '', valorStock: s.stockValue, mermas30d: s.wasteCost30, comprasMes: s.purchasesMonth, comprasPorProveedor: s.purchasesBySupplier,
    recomendaciones: s.recommendations.map(r => ({ prioridad: r.priority, area: r.area, titulo: r.title, detalle: r.detail, impactoEuros: r.impact })),
    platos: s.engineering.rows.map(r => ({ plato: r.name, pvp: r.price, coste: r.cost, margen: r.margin, foodCost: r.foodCostPct, vendidos30d: r.sold, clase: r.klass })) };
  const system = 'Eres Zina, la asistente de negocio de un restaurante en España (Kouzina Hub). Hablas al dueño de tú, en español de España, claro y directo.';
  const text = `Con estos datos reales, escribe un análisis breve (máximo 12 líneas) con las 3 a 5 cosas que más dinero le harían ganar o ahorrar esta semana, en orden. Para cada una: qué hacer, por qué y cuánto aproximadamente. Usa solo las cifras que aparecen; si falta un dato (recetas, costes), dilo. Sin Markdown complejo, viñetas con "•".\n\n${JSON.stringify(data).slice(0, 16000)}`;
  try { const out = await aiComplete({ cfg, env, system, text, maxTokens:1200 }); return json({ analysis: out.text, model: out.model }); }
  catch (e) { return json({ error: e.message }, 502); }
}

// Albarán o factura de proveedor por foto → líneas estructuradas para compararlas con el pedido.
async function handleDeliveryNoteVision(request, env, cfg) {
  let body; try { body=await request.json(); } catch (_) { return json({error:'JSON inválido'},400); }
  if (!body.image || typeof body.image!=='string' || body.image.length>7_000_000) return json({error:'Imagen ausente o demasiado grande (máximo 5 MB)'},400);
  const mime=['image/jpeg','image/png','image/webp'].includes(body.mimeType)?body.mimeType:'image/jpeg';
  const expected=Array.isArray(body.order?.lines)?body.order.lines.slice(0,60).map(l=>String(l.name||'').slice(0,80)).filter(Boolean):[];
  const system='Eres un asistente que transcribe albaranes y facturas de proveedores de restaurantes en España. Lee la tabla de productos de la imagen y transcribe solo lo que se pueda leer. No inventes líneas, cantidades ni precios: si algo no se lee, pon null. Ten en cuenta notas escritas a mano (por ejemplo "no viene", tachones o cantidades corregidas) y aplícalas a la cantidad recibida, explicándolo en note. Devuelve exclusivamente JSON válido con las claves: supplier, number, date (YYYY-MM-DD o null), lines (lista de {name, quantity, unit, unitPrice, total, note}), totalAmount, handwrittenNotes, confidence (high|medium|low). unitPrice es el precio unitario sin IVA si aparece.';
  const hint=expected.length?` Productos que se pidieron (pueden aparecer con otro nombre): ${expected.join(', ')}.`:'';
  try {
    const out=await aiComplete({cfg,env,system,text:'Transcribe este albarán.'+hint,image:body.image,mimeType:mime,json:true,maxTokens:3000});
    const raw=out.text, model=out.model;
    const parsed=parseJsonLoose(raw);
    if(!parsed||!Array.isArray(parsed.lines)) return json({error:'No se pudo leer el albarán. Prueba con una foto más recta y con buena luz.',rawText:raw,model},502);
    const n=v=>v===null||v===undefined||v===''?null:Number(String(v).replace(',','.'))||null;
    const result={supplier:parsed.supplier??null,number:parsed.number??null,date:parsed.date??null,totalAmount:n(parsed.totalAmount),handwrittenNotes:parsed.handwrittenNotes??null,confidence:parsed.confidence??'low',
      lines:parsed.lines.slice(0,100).map(l=>({name:String(l.name||'').slice(0,120),quantity:n(l.quantity),unit:l.unit?String(l.unit).slice(0,20):null,unitPrice:n(l.unitPrice),total:n(l.total),note:l.note?String(l.note).slice(0,200):null})).filter(l=>l.name)};
    let comparison=null, claim=null;
    if(body.order&&Array.isArray(body.order.lines)){
      const order={...body.order,lines:sanitizeLines(body.order.lines),supplier:String(body.order.supplier||''),createdAt:Number(body.order.createdAt)||Date.now(),deliveryNoteNumber:result.number||''};
      comparison=compareDelivery(order,result.lines);
      claim=comparison.ok?null:claimMessage(order,comparison);
    }
    return json({result,comparison,claim,model,reviewRequired:true});
  } catch(e){ return json({error:`Error leyendo el albarán: ${e.message}`},502); }
}

async function handleInventoryVision(request, env, cfg) {
  let body; try { body=await request.json(); } catch (_) { return json({error:'JSON inválido'},400); }
  if (!body.image || typeof body.image!=='string' || body.image.length>7_000_000) return json({error:'Imagen ausente o demasiado grande (máximo 5 MB)'},400);
  const mime=['image/jpeg','image/png','image/webp'].includes(body.mimeType)?body.mimeType:'image/jpeg';
  const dataUrl=`data:${mime};base64,${body.image}`;
  const isBottle=body.task==='bottle';
  const instructions=isBottle
    ? 'Analiza la botella y su etiqueta. Lee marca, nombre del producto, tipo, volumen declarado, graduación si aparece, lote y fecha impresa si es legible. Describe el nivel visible del líquido SOLO como estimación visual separada; no lo confundas con el volumen declarado.'
    : 'Analiza la etiqueta o envase de alimento. Lee marca, nombre exacto, descripción, cantidad por envase, peso neto, peso escurrido, volumen, ingredientes destacados, lote, fecha de caducidad o consumo preferente y código EAN/UPC si son visibles. Distingue claramente peso neto de peso escurrido y fecha de fabricación de fecha de caducidad.';
  const system='Eres un asistente experto en lectura visual de etiquetas comerciales y productos alimentarios para inventario de restaurantes. Inspecciona cuidadosamente la imagen, amplía mentalmente las zonas con texto pequeño y transcribe solo lo que puedas leer. No inventes ni completes datos. Si algo no se ve, devuelve null. Devuelve exclusivamente JSON válido, sin Markdown ni comentarios, con las claves: name, brand, description, quantity, unit, netWeightG, drainedWeightG, totalMl, alcoholPercent, expiry, lot, barcode, ingredients, remainingPercent, confidence, notes. quantity, netWeightG, drainedWeightG, totalMl, alcoholPercent y remainingPercent deben ser números o null. expiry debe ser YYYY-MM-DD solo si la fecha y su tipo son inequívocos; de lo contrario null. confidence debe ser high, medium o low. notes debe explicar brevemente qué no se pudo leer.';
  try {
    const out=await aiComplete({cfg,env,system,text:instructions+' Devuelve todos los campos solicitados. Conserva los textos y códigos exactamente como aparecen impresos.',image:body.image,mimeType:mime,json:true,maxTokens:1400});
    const raw=out.text, model=out.model;
    const parsed=parseJsonLoose(raw);
    if(!parsed || typeof parsed!=='object' || Array.isArray(parsed)){
      return json({error:'El modelo visual no devolvió JSON interpretable.',rawText:raw,model},502);
    }
    const result={
      name:parsed.name??null,brand:parsed.brand??null,description:parsed.description??null,
      quantity:parsed.quantity??null,unit:parsed.unit??null,expiry:parsed.expiry??null,
      lot:parsed.lot??null,barcode:parsed.barcode??null,netWeightG:parsed.netWeightG??null,
      drainedWeightG:parsed.drainedWeightG??null,totalMl:parsed.totalMl??null,
      alcoholPercent:parsed.alcoholPercent??null,remainingPercent:parsed.remainingPercent??null,
      confidence:parsed.confidence??'low',notes:parsed.notes??null,rawText:raw,
      ingredients:parsed.ingredients??null
    };
    return json({result,model,reviewRequired:true,structured:true});
  } catch(e){ return json({error:`Error de análisis visual: ${e.message}`},502); }
}

export class RestaurantRoom {
  constructor(ctx, env = {}) {
    this.ctx = ctx;
    this.env = env;
    this.link = new LovableLink(this); // reservas e inventario de Lovable (docs/RESERVAS.md)
    this.caja = new Caja(this);        // cobros, cortes de caja e informes de ventas (docs/CAJA.md)
    this.turn = Promise.resolve();
    this.ready = ctx.blockConcurrencyWhile(async () => {
      let state = await ctx.storage.get('state');
      if (!state) {
        state = initialState(env.KOUZINA_SEED);
        await ctx.storage.put('state', state);
      }
      this.state = state;
      const dailyMenu=this.state.menu.flatMap(cat=>cat.items||[]).find(item=>item.id==='menu-dia');
      if(dailyMenu&&!dailyMenu.kind){const seed=DEMO_MENU.flatMap(cat=>cat.items||[]).find(item=>item.id==='menu-dia');if(seed)Object.assign(dailyMenu,structuredClone(seed));await ctx.storage.put('state',this.state);}
      // One-time migration: shops seeded before Instant payment existed have no `settings` at
      // all yet. Default it on, same as a brand-new shop now gets from initialState().
      if (!this.state.settings) { this.state.settings = { instantPaymentAll:true }; await ctx.storage.put('state', this.state); }
      // VERI*FACTU: tiendas anteriores no tienen datos fiscales; quedan desactivados hasta configurarlos.
      if (!this.state.fiscal) { Object.assign(this.state, { fiscal:defaultFiscal(), invoices:[], invoiceCounters:{}, vfLast:null }); await ctx.storage.put('state', this.state); }
      if (!this.state.vfQueue) { this.state.vfQueue = []; this.state.vfFlow = { waitSeconds:INITIAL_WAIT_SECONDS, nextAt:0, lastSentAt:0, lastError:'', paused:false, attempts:0 }; }
      // Modalidad sin remisión: registro de eventos y cola de firma.
      if (!this.state.sif) {
        this.state.sif = { seq:0, lastEvent:null, counts:{}, invoicesSince:0, lastSummaryAt:0, queue:[], lastError:'', signed:0 };
        // Año de la última factura en VERI*FACTU (regla del año natural).
        const lastVf = (this.state.invoices || []).find(inv => (inv.verifactu?.modo || 'verifactu') === 'verifactu');
        if (lastVf && this.state.vfYear == null) this.state.vfYear = madridYear(lastVf.issuedAt);
      }
      await this.link.load();
      await this.caja.load();
    });
  }
  // Una detrás de otra: dos cobros a la vez no pueden leer y guardar el mismo día a la par.
  exclusive(fn) { const run = this.turn.then(fn); this.turn = run.catch(() => {}); return run; }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname === '/api/realtime' && request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type:'state', state:this.state }));
      return new Response(null, { status:101, webSocket:client });
    }
    if (url.pathname === '/api/state' && request.method === 'GET') return json({ state:this.state });
    // Con las ventas del último mes, para el asistente. Fuera de /api/: solo se llega desde el propio Worker.
    if (url.pathname === '/estado-con-ventas') return json({ state:await this.caja.stateWithSales(SALES_DAYS) });
    if (url.pathname === '/api/backoffice' && request.method === 'GET') return json(backofficeSummary(await this.caja.stateWithSales(SALES_DAYS)));
    if (/^\/api\/(caja|ventas)(\/|$)/.test(url.pathname)) return this.caja.handle(request, url);
    if (url.pathname.startsWith('/api/ai/') && ['/api/ai/config','/api/ai/inventory','/api/ai/albaran','/api/ai/insights','/api/ai/zina'].includes(url.pathname)) return this.handleAi(request, url);
    if (url.pathname === '/api/reservas' || url.pathname.startsWith('/api/reservas/')) return this.link.handle(request, url);
    if (url.pathname.startsWith('/api/hub/')) return this.handleHub(request, url);
    if (url.pathname.startsWith('/api/loyalty/') || url.pathname.startsWith('/wallet/')) {
      const shop = url.pathname.startsWith('/wallet/') ? url.pathname.split('/')[2] : shopOf(url);
      return handleLoyalty(this, request, url, shop);
    }
    if (url.pathname === '/api/action' && request.method === 'POST') {
      let action;
      try { action = await request.json(); } catch (_) { return json({error:'Invalid JSON'},400); }
      return this.exclusive(() => this.act(action));
    }
    if (url.pathname === '/api/verifactu/flush' && request.method === 'POST') {
      // Envío manual: reanuda tras un error de mensaje corregido, pero respeta
      // siempre el tiempo de espera que fija la AEAT.
      this.state.vfFlow.paused = false;
      if (Date.now() < Number(this.state.vfFlow.nextAt || 0)) { await this.scheduleSubmission(); return json({ ok:false, waitUntil:this.state.vfFlow.nextAt, state:this.state }); }
      const result = await this.submitPending();
      return json({ ...result, state:this.state });
    }
    if (url.pathname === '/api/invoices' && request.method === 'GET') {
      const all = [...(await this.ctx.storage.list({ prefix:'inv:' })).values()].sort((a,b) => a.issuedAt - b.issuedAt || a.number - b.number);
      return json({ invoices:all });
    }
    if (url.pathname === '/api/sif/events' && request.method === 'GET') {
      const events = [...(await this.ctx.storage.list({ prefix:'evt:' })).values()].sort((a,b) => a.seq - b.seq);
      return json({ events, chain:verifyEventChain(events) });
    }
    if (url.pathname === '/api/sif/export' && request.method === 'GET') {
      // Exportación de registros firmados, para entregarlos si la AEAT los requiere.
      const kind = url.searchParams.get('type') === 'eventos' ? 'eventos' : 'registros';
      const now = Date.now();
      const records = kind === 'eventos'
        ? [...(await this.ctx.storage.list({ prefix:'evt:' })).values()].sort((a,b) => a.seq - b.seq)
        : [...(await this.ctx.storage.list({ prefix:'inv:' })).values()].filter(inv => inv.verifactu?.modo === 'noverifactu').sort((a,b) => a.issuedAt - b.issuedAt || a.number - b.number);
      const xmls = records.map(r => kind === 'eventos' ? (r.firmado || eventXml(r)) : (r.verifactu.firmado || registroAltaFirmable(r, this.sifOpts())));
      const from = records[0] ? (kind === 'eventos' ? records[0].fechaHoraHuso : records[0].verifactu.fechaHoraHusoGenRegistro) : '';
      const to = records.at(-1) ? (kind === 'eventos' ? records.at(-1).fechaHoraHuso : records.at(-1).verifactu.fechaHoraHusoGenRegistro) : '';
      const body = exportDocument(kind, xmls, { obligado:this.state.fiscal, from, to });
      if (this.state.fiscal?.mode === 'noverifactu' && this.state.fiscal?.nif) {
        this.newEvents = [];
        this.addEvent(kind === 'eventos' ? '09' : '08', now, `${records.length} registros`);
        const entries = { state:this.state }; for (const ev of this.newEvents) entries[`evt:${ev.id}`] = ev; this.newEvents = [];
        await this.ctx.storage.put(entries);
        await this.signPending();
      }
      return new Response(body, { headers:{ 'content-type':'application/xml; charset=utf-8', 'content-disposition':`attachment; filename="${kind}-${this.state.fiscal?.nif || 'local'}.xml"` } });
    }
    if (url.pathname === '/api/verifactu/verify' && request.method === 'GET') {
      const all = [...(await this.ctx.storage.list({ prefix:'inv:' })).values()].sort((a,b) => a.issuedAt - b.issuedAt || a.number - b.number);
      return json(verifyChain(all));
    }
    return json({error:'Not found'},404);
  }

  async act(action) {
    // Local con servidor propio (Kouzina Local): la nube es una copia. Cobros y
    // facturación solo se hacen en el local; lo demás se aplica aquí para que
    // se vea al momento y se deja en el buzón para que el local lo recoja.
    const hubManaged = this.state.hub?.managed === true;
    if (hubManaged && HUB_LOCAL_ONLY.has(action?.type)) return json({error:'Este local cobra y factura desde su servidor local. Hazlo desde el TPV del local.'},409);
    // Reintento de un cobro que sí llegó, aunque se perdiera la respuesta: ya está hecho.
    if (action?.op && this.state.paid.some(p => p.op === action.op)) return json({ state:this.state, invoices:[], repetido:true });
    const now = Date.now();
    await this.caja.prepare(action, now);
    const snapshot = structuredClone(this.state);
    const begin = () => { this.newInvoices = []; this.newEvents = []; this.link.begin(); this.caja.begin(); };
    begin();
    let linkPending;
    // Si algo falla a medias, no queda nada a medias: ni en pantalla ni en el libro.
    try {
      this.state.paid.push(...this.caja.recalled);
      const error = this.apply(action, now);
      if (error) { begin(); this.state = snapshot; return json({error},400); }
      // Estado, facturas y libro de ventas se guardan en una sola escritura atómica: nunca
      // queda un cobro sin su registro de facturación ni al revés.
      let entries = { state:this.state };
      if (this.link.active) {
        this.link.afterAction(action, snapshot);
        if (this.link.cacheDirty) { entries['link:cache'] = this.link.cache; this.link.cacheDirty = false; this.link.notify(); }
      }
      linkPending = this.link.commit(entries);
      for (const invoice of this.newInvoices) entries[`inv:${invoice.numSerie}`] = invoice;
      for (const ev of this.newEvents || []) entries[`evt:${ev.id}`] = ev;
      this.newEvents = [];
      entries = this.caja.commit(entries);
      if (hubManaged) {
        const inbox = (await this.ctx.storage.get('hub:inbox')) || [];
        inbox.push({ id:crypto.randomUUID(), action, at:Date.now() });
        entries['hub:inbox'] = inbox.slice(-2000);
      }
      await this.ctx.storage.put(entries);
    } catch (e) { this.caja.rollback(); begin(); this.state = snapshot; throw e; }
    this.broadcast();
    if (this.newInvoices.length || linkPending) await this.scheduleSubmission();
    if (this.state.sif?.queue?.length) await this.signPending();
    const { closing } = this.caja;
    return json({ state:this.state, invoices:this.newInvoices.map(inv => inv.numSerie), ...(closing ? { corte:closing.value } : {}) });
  }

  // Rastro de lo anulado (no es una venta): queda en el historial. Las comandas que pasan
  // por cocina se apuntan aparte, para imprimir allí el aviso de que ya no se preparen.
  voidOrders(orders, now, more = {}) {
    const comandas = orders.filter(o => !o.instant).map(o => ({ id:o.id, items:(o.items || []).map(i => ({ name:i.name, qty:i.qty })) }));
    this.caja.void({ id:crypto.randomUUID(), tableId:orders[0].tableId, at:now, total:round2(orders.reduce((sum, o) => sum + Number(o.total || 0), 0)), items:paidItemsSummary(orders), ...(comandas.length ? { comandas } : {}), ...more });
  }

  addDeliveryNote(note, now) {
    const lines = note.lines || [];
    const total = Math.round(lines.reduce((s, l) => s + Number(l.qty) * Number(l.unitPrice || 0), 0) * 100) / 100;
    this.state.deliveryNotes = [{ id:note.id, supplier:String(note.supplier || '').slice(0, 120), number:String(note.number || '').slice(0, 60),
      date:String(note.date || new Date(now).toISOString().slice(0, 10)).slice(0, 10), lines, total, declaredTotal:Number(note.declaredTotal) || null,
      orderId:note.orderId || '', incidents:note.incidents || [], source:note.source || 'manual', createdAt:now }, ...(this.state.deliveryNotes || []).filter(n => n.id !== note.id)].slice(0, 400);
  }

  addPriceAlerts(alerts) {
    if (!alerts.length) return;
    this.state.priceAlerts = [...alerts, ...(this.state.priceAlerts || [])].slice(0, 100);
  }

  apply(action, now = Date.now()) {
    if (!action || typeof action.type !== 'string') return 'Invalid action';
    switch (action.type) {
      case 'cash.float': case 'cash.move': case 'cash.move.void': case 'cash.drawer': case 'cash.close': {
        const error = this.caja.apply(action, now);
        if (error) return error;
        break;
      }
      case 'order.create': {
        const order = action.order;
        if (!order || !Array.isArray(order.items) || !order.items.length || !Number.isFinite(Number(order.total))) return 'Invalid order';
        if (this.state.orders.some(item => item.id === order.id) || this.state.paid.some(item => item.id === order.id)) return null;
        order.status = ['preparing','ready'].includes(order.status) ? order.status : 'new';
        // El reloj manda el del servidor: el del móvil del cliente puede ir mal.
        order.createdAt = Math.min(Number(order.createdAt) || now, now);
        order.cancelUntil = order.source === 'staff' ? now : now + CANCEL_MS;
        order.items = order.items.map(item => ({itemId:String(item.itemId||'').slice(0,80),name:String(item.name || '').slice(0,120),qty:Math.max(1,Math.min(50,Number(item.qty)||1)),modifiers:Array.isArray(item.modifiers)?item.modifiers.map(x=>String(x).slice(0,160)):[],courses:Array.isArray(item.courses)?item.courses.slice(0,12).map(c=>({courseId:String(c.courseId||'').slice(0,80),courseName:String(c.courseName||'').slice(0,80),optionId:String(c.optionId||'').slice(0,80),optionName:String(c.optionName||'').slice(0,120),supplement:Math.max(0,Number(c.supplement)||0)})):[],lineTotal:Number(item.lineTotal)||0,done:false}));
        order.total = Math.max(0,Math.min(100000,Number(order.total)));
        order.tableId = String(order.tableId || 'Para recoger').slice(0,24);
        order.pickupCode = order.tableId === 'Para recoger' ? String(order.pickupCode || '').replace(/[^0-9]/g,'').slice(0,4) : null;
        order.pickupArrived = false;
        order.source = order.source === 'staff' ? 'staff' : 'qr';
        if (allItemsInstant(this.state, order.items)) {
          order.instant = true;
          order.status = 'ready';
          order.items = order.items.map(item => ({ ...item, done:true }));
        } else {
          order.instant = false;
        }
        this.state.orders.unshift(order);
        break;
      }
      // --- Comanda de mesa que se guarda sola ------------------------------
      // Cada producto que el equipo añade o quita se guarda al momento. Los
      // productos nuevos van a la comanda "pendiente de cocina" de la mesa (o a
      // la de pago inmediato); lo ya enviado a cocina no se mezcla.
      case 'table.item.add': {
        const tableId = String(action.tableId || '').slice(0,24);
        const raw = action.item;
        if (!tableId || !raw || !raw.itemId || !Number.isFinite(Number(raw.lineTotal))) return 'Invalid item';
        if (!this.state.tables.some(t => t.id === tableId)) return 'esa mesa ya no existe';
        const item = sanitizeOrderItem(raw);
        const instant = isInstantMenuItem(this.state, item.itemId);
        let order = this.state.orders.find(o => o.tableId === tableId && o.source === 'staff' && !o.splitPaidCount && (instant ? (o.instant && o.status === 'ready') : (!o.instant && o.status === 'new')));
        if (!order) {
          let id = String(action.orderId || '').slice(0,80);
          if (!id || this.state.orders.some(o => o.id === id) || this.state.paid.some(p => p.id === id)) id = crypto.randomUUID();
          order = { id, tableId, source:'staff', status:instant ? 'ready' : 'new', instant, createdAt:now, cancelUntil:now, pickupCode:null, pickupArrived:false, items:[], total:0 };
          this.state.orders.unshift(order);
        }
        const key = lineKey(item);
        const same = order.items.find(line => lineKey(line) === key);
        if (same) { same.qty = Math.min(99, same.qty + item.qty); same.lineTotal = round2(Number(same.lineTotal || 0) + item.lineTotal); }
        else order.items.push({ ...item, done:instant });
        order.total = round2(order.items.reduce((sum, line) => sum + Number(line.lineTotal || 0), 0));
        order.updatedAt = now;
        break;
      }
      case 'table.item.remove': {
        const order = this.state.orders.find(o => o.id === action.orderId);
        if (!order) return 'esa comanda ya no está abierta';
        if (order.splitPaidCount) return 'Esta comanda ya tiene pagos parciales';
        // Con varios dispositivos a la vez la posición puede haber cambiado: manda la línea.
        let index = Number(action.index);
        if (typeof action.key === 'string' && (!order.items[index] || lineKey(order.items[index]) !== action.key)) index = order.items.findIndex(l => lineKey(l) === action.key);
        action = { ...action, index };
        const line = order.items[Number(action.index)];
        if (!line) return 'ese producto ya no está en la comanda';
        const unit = Number(line.lineTotal || 0) / Math.max(1, Number(line.qty) || 1);
        if (Number(line.qty) > 1) { line.qty -= 1; line.lineTotal = round2(Number(line.lineTotal) - unit); }
        else order.items.splice(Number(action.index), 1);
        if (!order.items.length) { this.state.orders = this.state.orders.filter(o => o.id !== order.id); break; }
        order.total = round2(order.items.reduce((sum, l) => sum + Number(l.lineTotal || 0), 0));
        if (['preparing','ready'].includes(order.status) && !order.instant) order.status = order.items.every(l => l.done) ? 'ready' : order.status;
        order.updatedAt = now;
        break;
      }
      case 'table.cancel': {
        const tableId = String(action.tableId || '').slice(0,24);
        const orders = this.state.orders.filter(o => o.tableId === tableId);
        if (!orders.length) return null;
        if (orders.some(o => o.splitPaidCount)) return 'La mesa tiene pagos parciales: termina de cobrarla';
        this.state.orders = this.state.orders.filter(o => o.tableId !== tableId);
        this.voidOrders(orders, now);
        break;
      }
      case 'order.cancel': {
        const order = this.state.orders.find(item => item.id === action.id);
        if (!order || order.source !== 'qr' || now >= Number(order.cancelUntil || 0) + CANCEL_MARGIN_MS || order.splitPaidCount || (!order.instant && order.items.some(i => i.done))) return 'Este pedido ya no se puede cancelar';
        this.state.orders = this.state.orders.filter(item => item !== order);
        this.voidOrders([order], now, { por:'cliente' });
        this.state.calls.unshift({ id:crypto.randomUUID(), tableId:order.pickupCode ? `Recogida ${order.pickupCode}` : order.tableId, text:'ha cancelado su pedido', createdAt:now });
        break;
      }
      case 'order.status': {
        const order = this.state.orders.find(item => item.id === action.id);
        if (!order || order.status !== 'new') return 'esa comanda ya no está pendiente';
        order.status = 'preparing';
        break;
      }
      case 'order.item': {
        const order = this.state.orders.find(item => item.id === action.id);
        if (!order || !['new','preparing'].includes(order.status) || !order.items[action.index]) return 'ese producto ya no está en la comanda';
        order.items[action.index].done = Boolean(action.done);
        if (order.items.every(item => item.done)) order.status = 'ready';
        else order.status = 'preparing';
        break;
      }
      case 'order.pay.partial': {
        const order=this.state.orders.find(item=>item.id===action.id); if(!order) return 'esa comanda ya no está abierta';
        const pending=Number(order.remainingTotal ?? order.total); const paidCount=Number(order.splitPaidCount||0); const count=Math.max(2,Math.min(12,Number(action.splitCount)||2));
        // Dos dispositivos a la vez, o el reintento de uno que perdió la conexión: cada parte se cobra una vez.
        if(Number(action.part) && Number(action.part)!==paidCount+1) return 'Esa parte ya está cobrada';
        const amount=round2(Math.min(pending,Math.max(0,Number(action.amount)||0))); if(!amount) return 'Invalid payment amount';
        order.remainingTotal=Math.max(0,Math.round((pending-amount)*100)/100); order.splitPaidCount=paidCount+1;
        const last=order.remainingTotal<=0.009;
        const paid=this.caja.pay({id:order.id,tableId:order.tableId,total:amount,method:String(action.method||'No especificado').slice(0,40),...this.caja.paidAt(action,now),partial:true,last,part:order.splitPaidCount,parts:count,...paidDetail([order],this.vatRateOf())});
        if(last){
          // La factura se emite por el total del pedido al completarse el último pago.
          const methods=[...new Set(this.state.paid.filter(p=>p.id===order.id&&p.partial).map(p=>p.method))];
          const invoiceError=this.issueInvoice({ orders:[order], total:Number(order.total), method:methods.length>1?'Mixto':methods[0], tableId:order.tableId, now });
          if(invoiceError) return invoiceError;
          Object.assign(paid, this.takeInvoiceRef());
          this.consumeInventory(order);this.state.orders=this.state.orders.filter(item=>item.id!==order.id);
        }
        break;
      }
      case 'table.account.close': {
        const tableId=String(action.tableId||'').slice(0,24);
        const ids=Array.isArray(action.orderIds)?action.orderIds.map(String):[];
        if(!tableId || !ids.length || new Set(ids).size!==ids.length) return 'Invalid table account';
        const orders=this.state.orders.filter(o=>o.tableId===tableId && ids.includes(o.id));
        if(!orders.length || orders.length!==ids.length) return 'la cuenta ha cambiado en otro aparato';
        const gross=Math.round(orders.reduce((sum,o)=>sum+Number(o.remainingTotal ?? o.total ?? 0),0)*100)/100;
        const discount=Math.max(0,Math.min(100,Number(action.discountPercent)||0));
        const courtesy=Boolean(action.courtesy);
        const total=courtesy?0:Math.round(gross*(1-discount/100)*100)/100;
        if(!Number.isFinite(gross) || gross<0) return 'Invalid account total';
        const alreadyPaid = this.state.paid.filter(p=>p.partial && ids.includes(p.id)).reduce((sum,p)=>sum+Number(p.total||0),0);
        let customer = null;
        if (action.customer && !courtesy) { const c = normalizeCustomer(action.customer); if (c.error) return c.error; customer = c.customer; }
        const invoiceError = courtesy ? null : this.issueInvoice({ orders, total:Math.round((total+alreadyPaid)*100)/100, method:alreadyPaid?'Mixto':action.method, tableId, discountPercent:discount, now, customer });
        if (invoiceError) return invoiceError;
        this.caja.pay({id:crypto.randomUUID(),tableId,total,gross,discountPercent:discount,method:courtesy?'Invitación / cortesía':String(action.method||'No especificado').slice(0,40),...this.caja.paidAt(action,now),orderIds:orders.map(o=>o.id),courtesy,invoiceRequested:Boolean(action.invoiceRequested),...this.takeInvoiceRef(),...paidDetail(orders,this.vatRateOf())});
        for(const order of orders) this.consumeInventory(order, courtesy?0:1-discount/100);
        this.state.orders=this.state.orders.filter(o=>o.tableId!==tableId || !ids.includes(o.id));
        break;
      }
      case 'order.pay': {
        const index = this.state.orders.findIndex(item => item.id === action.id);
        if (index < 0) return 'esa comanda ya no está abierta';
        const pendingOrder = this.state.orders[index];
        let customer = null;
        if (action.customer) { const c = normalizeCustomer(action.customer); if (c.error) return c.error; customer = c.customer; }
        const invoiceError = this.issueInvoice({ customer, orders:[pendingOrder], total:Number(pendingOrder.splitPaidCount ? pendingOrder.total : (pendingOrder.remainingTotal ?? pendingOrder.total)), method:pendingOrder.splitPaidCount?'Mixto':action.method, tableId:pendingOrder.tableId, now });
        if (invoiceError) return invoiceError;
        const order = this.state.orders.splice(index,1)[0];
        this.caja.pay({id:order.id,tableId:order.tableId,total:Number(order.remainingTotal ?? order.total),method:String(action.method || 'No especificado').slice(0,40),...this.caja.paidAt(action,now),...this.takeInvoiceRef(),...paidDetail([order],this.vatRateOf())});
        this.consumeInventory(order);
        break;
      }
      case 'invoice.fromPaid': {
        const c = normalizeCustomer(action.customer || {});
        if (c.error) return c.error;
        const err = this.invoiceFromPaid({ paidId:String(action.paidId || ''), customer:c.customer, now });
        if (err) return err;
        break;
      }
      case 'fiscal.update': {
        const previous = this.state.fiscal || defaultFiscal();
        const next = normalizeFiscal(action.patch || {}, previous);
        // La cadena de registros pertenece a un NIF: no se puede cambiar una vez emitida la primera factura.
        if (this.state.vfLast && next.nif !== previous.nif) return 'El NIF no puede cambiarse después de emitir facturas';
        if (this.state.vfLast && previous.entorno === 'produccion' && next.entorno !== 'produccion') return 'No se puede volver a pruebas tras emitir en producción';
        if (next.enabled) { const problems = fiscalProblems(next); if (problems.length) return `Datos fiscales incompletos: ${problems.join(', ')}`; }
        const fromMode = previous.mode || 'verifactu';
        const modeProblem = modeChangeProblem({ from:fromMode, to:next.mode, verifactuYear:this.state.vfYear, now });
        if (modeProblem) return modeProblem;
        if (next.mode === 'noverifactu' && !nifValid(next.nif)) return 'Para facturar sin remisión, indica antes el NIF del emisor';
        // Paso a «sin remisión» (o primera activación): evento 01. Vuelta a VERI*FACTU: evento 02.
        const wasNoVf = fromMode === 'noverifactu' && previous.enabled, isNoVf = next.mode === 'noverifactu' && next.enabled;
        this.state.fiscal = next;
        if (isNoVf && !wasNoVf) { this.addEvent('01', now); this.state.sif.lastSummaryAt = now; }
        if (wasNoVf && !isNoVf) this.addEvent('02', now);
        break;
      }
      case 'call.create': {
        if (!action.call) return 'Invalid call';
        this.state.calls.unshift({id:String(action.call.id || crypto.randomUUID()),tableId:String(action.call.tableId || 'Recogida').slice(0,24),createdAt:now});
        this.state.calls = this.state.calls.slice(0, 100);
        break;
      }
      case 'call.dismiss': this.state.calls = this.state.calls.filter(call => call.id !== action.id); break;
      case 'table.create': {
        const table = action.table;
        if (!table || !/^[A-Z0-9-]{1,8}$/.test(String(table.id || '').toUpperCase())) return 'Invalid table';
        if (this.state.tables.some(item => item.id === table.id)) return 'esa mesa ya existe';
        this.state.tables.push({id:String(table.id).toUpperCase(),area:String(table.area || 'Sala').slice(0,30),sort:Number(table.sort)||0});
        break;
      }
      case 'table.delete': {
        const hasOpenOrder = this.state.orders.some(order => order.tableId === action.id && order.status !== 'paid');
        if (hasOpenOrder) return 'esa mesa tiene una comanda abierta';
        this.state.tables = this.state.tables.filter(table => table.id !== action.id);
        break;
      }
      case 'pickup.arrived': {
        const order = this.state.orders.find(item => item.id === action.id && item.tableId === 'Para recoger');
        if (!order) return 'ese pedido ya no está pendiente de recoger';
        order.pickupArrived = true;
        break;
      }
      case 'menu.package.update': {
        let selected=null;for(const cat of this.state.menu) selected ||= cat.items.find(item=>item.id===action.itemId);
        if(!selected) return 'ese plato ya no está en la carta';
        if(!Array.isArray(action.courses)||action.courses.length<1||action.courses.length>12) return 'Invalid package courses';
        selected.kind='package';selected.price=Math.max(0,Math.min(100000,Number(action.price)||0));
        selected.courses=action.courses.slice(0,12).map((course,index)=>({id:String(course.id||'course-'+index).slice(0,80),name:String(course.name||'').slice(0,80),required:course.required!==false,options:Array.isArray(course.options)?course.options.slice(0,50).map((option,j)=>({id:String(option.id||'option-'+j).slice(0,80),name:String(option.name||'').slice(0,120),supplement:Math.max(0,Math.min(10000,Number(option.supplement)||0)),available:option.available!==false})).filter(option=>option.name):[] })).filter(course=>course.name);
        if(!selected.courses.length||selected.courses.some(course=>course.required&&!course.options.length)) return 'Required courses need options';
        break;
      }
      // Extras de un plato (nombre y precio), p. ej. «Doble huevo +1,50 €» o «3 bogavantes +18 €».
      case 'menu.modifiers.set': {
        let selected = null;
        for (const cat of this.state.menu) selected ||= cat.items.find(item => item.id === action.id);
        if (!selected) return 'ese plato ya no está en la carta';
        if (!Array.isArray(action.modifiers)) return 'Invalid modifiers';
        const seen = new Set(), names = new Set();
        selected.modifiers = action.modifiers.slice(0, 30).map(m => {
          const name = String(m?.name || '').trim().slice(0, 60);
          if (!name || names.has(name.toLowerCase())) return null; names.add(name.toLowerCase());
          const price = Math.round(Math.max(0, Math.min(500, Number(m?.price) || 0)) * 100) / 100;
          let id = String(m?.id || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40) || name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'extra';
          while (seen.has(id)) id = `${id}-${seen.size}`; seen.add(id);
          return name ? { id, name, price } : null;
        }).filter(Boolean);
        break;
      }
      case 'menu.item.save': { const error = saveMenuItem(this.state.menu, action); if (error) return error; break; }
      case 'menu.category.save': { const error = saveCategory(this.state.menu, action); if (error) return error; break; }
      case 'menu.category.remove': { const error = removeCategory(this.state.menu, String(action.id || '')); if (error) return error; break; }
      case 'menu.item.remove': { const error = removeMenuItem(this.state.menu, String(action.id || '')); if (error) return error; this.state.recipes = (this.state.recipes || []).filter(r => r.menuItemId !== String(action.id)); break; }
      case 'menu.toggle': {
        let selected = null;
        for (const cat of this.state.menu) selected ||= cat.items.find(item => item.id === action.id);
        if (!selected) return 'ese plato ya no está en la carta';
        selected.available = selected.available === false;
        break;
      }
      case 'menu.instant.toggle': {
        let selected = null;
        for (const cat of this.state.menu) selected ||= cat.items.find(item => item.id === action.id);
        if (!selected) return 'ese plato ya no está en la carta';
        selected.instantPayment = selected.instantPayment !== true;
        break;
      }
      case 'menu.media.update': {
        let selected = null;
        for (const cat of this.state.menu) selected ||= cat.items.find(item => item.id === action.itemId);
        if (!selected) return 'ese plato ya no está en la carta';
        const patch = sanitizeMediaPatch(action.patch);
        if (!patch) return 'Invalid media';
        for (const [key, value] of Object.entries(patch)) { if (value === null) delete selected[key]; else selected[key] = value; }
        break;
      }
      case 'suppliers.update': {
        if (!Array.isArray(action.suppliers)) return 'Invalid suppliers';
        this.state.suppliers = action.suppliers.slice(0, 200).map(sanitizeSupplier).filter(Boolean);
        break;
      }
      case 'purchase.create': {
        const o = action.order || {};
        const lines = sanitizeLines(o.lines);
        if (!lines.length) return 'El pedido no tiene líneas';
        this.state.purchaseOrders = this.state.purchaseOrders || [];
        const id = String(o.id || `po-${now}`).slice(0, 60);
        if (this.state.purchaseOrders.some(p => p.id === id)) return null;
        this.state.purchaseOrders.unshift({ id, supplier:String(o.supplier || '').slice(0, 120), lines, total:orderTotal(lines), note:String(o.note || '').slice(0, 500),
          deliveryDate:String(o.deliveryDate || '').slice(0, 10), status:'draft', source:o.source === 'assistant' ? 'assistant' : 'app', createdAt:now });
        this.state.purchaseOrders = this.state.purchaseOrders.slice(0, 200);
        break;
      }
      case 'purchase.status': {
        const order = (this.state.purchaseOrders || []).find(p => p.id === action.id);
        if (!order) return 'Pedido no encontrado';
        if (!['sent', 'cancelled', 'draft'].includes(action.status)) return 'Estado no válido';
        if (['received', 'partial'].includes(order.status)) return 'El pedido ya se recibió';
        order.status = action.status; if (action.status === 'sent') { order.sentAt = now; order.sentVia = String(action.via || '').slice(0, 20); }
        break;
      }
      case 'purchase.receive': {
        // Recepción (con o sin albarán): suma existencias, actualiza el coste y deja las incidencias.
        const order = (this.state.purchaseOrders || []).find(p => p.id === action.id);
        if (!order) return 'Pedido no encontrado';
        if (['received', 'partial', 'cancelled'].includes(order.status)) return 'El pedido ya está cerrado';
        const received = sanitizeLines(action.received);
        const before = structuredClone(this.state.inventory);
        for (const line of received) {
          const item = this.state.inventory.find(i => i.id === line.inventoryId);
          if (!item) continue;
          item.quantity = Math.round(((Number(item.quantity) || 0) + line.qty) * 1000) / 1000;
          if (line.unitPrice > 0 && action.updateCosts !== false) item.costPerUnit = line.unitPrice;
        }
        this.addPriceAlerts(priceChanges(before, this.state.inventory, now, `albarán ${order.supplier}`.trim()));
        const incidents = (Array.isArray(action.incidents) ? action.incidents : []).slice(0, 50).map(t => String(t).slice(0, 300)).filter(Boolean);
        order.received = received; order.receivedAt = now; order.incidents = incidents;
        order.deliveryNoteNumber = String(action.deliveryNoteNumber || '').slice(0, 60);
        order.status = incidents.length ? 'partial' : 'received';
        this.addDeliveryNote({ id:`alb-${order.id}`, supplier:order.supplier, number:order.deliveryNoteNumber, date:new Date(now).toISOString().slice(0, 10), lines:received, orderId:order.id, incidents, source:action.fromPhoto ? 'foto' : 'manual' }, now);
        break;
      }
      case 'delivery.record': {
        // Albarán sin pedido previo: suma existencias, actualiza costes y queda en el histórico.
        const d = action.note || {};
        const lines = sanitizeDeliveryLines(d.lines);
        if (!lines.length) return 'El albarán no tiene líneas';
        const id = String(d.id || `alb-${now}`).slice(0, 60);
        if ((this.state.deliveryNotes || []).some(n => n.id === id)) return null;
        const supplier = String(d.supplier || '').trim().slice(0, 120);
        const before = structuredClone(this.state.inventory);
        const taken = new Set(this.state.inventory.map(i => i.id));
        for (const line of lines) {
          let item = this.state.inventory.find(i => i.id === line.inventoryId);
          if (!item && line.newItem) {
            if (this.state.inventory.length >= 300) return 'El inventario está lleno (300 referencias)';
            item = { id:slugId(line.name, taken), name:line.name, kind:'food', unit:line.unit, quantity:0, costPerUnit:0, costUnit:line.unit, supplier, minStock:0, yieldPct:100 };
            taken.add(item.id); this.state.inventory.push(item);
          }
          if (!item) continue;
          line.inventoryId = item.id;
          const q = convertQty(line.qty, line.unit, item.unit || line.unit);
          item.quantity = Math.round(((Number(item.quantity) || 0) + (q ?? line.qty)) * 1000) / 1000;
          if (line.unitPrice > 0 && d.updateCosts !== false) {
            const per = convertQty(1, item.costUnit || item.unit, line.unit); // precio por unidad del albarán → unidad del coste
            item.costPerUnit = Math.round(line.unitPrice * (per ?? 1) * 10000) / 10000;
          }
          if (supplier && !item.supplier) item.supplier = supplier;
        }
        this.addPriceAlerts(priceChanges(before, this.state.inventory, now, `albarán ${supplier}`.trim()));
        this.addDeliveryNote({ id, supplier, number:d.number, date:d.date, lines:lines.map(({ newItem, ...l }) => l), incidents:[], source:d.fromPhoto ? 'foto' : 'manual', declaredTotal:d.declaredTotal }, now);
        break;
      }
      case 'inventory.count': {
        // Recuento físico: fija las existencias y guarda la diferencia (en unidades y en euros).
        const counts = (Array.isArray(action.counts) ? action.counts : []).slice(0, 300);
        const lines = [];
        for (const c of counts) {
          const item = this.state.inventory.find(i => i.id === c.id); if (!item) continue;
          const counted = Math.max(0, Math.round((Number(c.qty) || 0) * 1000) / 1000);
          const field = item.kind === 'bottle' ? 'remainingMl' : 'quantity', unit = item.kind === 'bottle' ? 'ml' : (item.unit || '');
          const expected = Number(item[field]) || 0, diff = Math.round((counted - expected) * 1000) / 1000;
          item[field] = counted;
          lines.push({ inventoryId:item.id, name:item.name, unit, expected, counted, diff, value: item.kind === 'bottle' ? 0 : costOfQty(item, diff, item.unit) });
        }
        if (!lines.length) return 'No hay nada que contar';
        this.state.stockCounts = [{ id:String(action.id || `cnt-${now}`).slice(0, 60), at:now, note:String(action.note || '').slice(0, 300), lines,
          diffValue: Math.round(lines.reduce((s, l) => s + l.value, 0) * 100) / 100 }, ...(this.state.stockCounts || [])].slice(0, 60);
        break;
      }
      case 'inventory.waste': {
        const item = this.state.inventory.find(i => i.id === action.inventoryId);
        if (!item) return 'Producto no encontrado';
        const unit = String(action.unit || item.unit || '').slice(0, 20);
        const qty = Math.max(0, Number(action.qty) || 0); if (!qty) return 'Indica la cantidad';
        const inStock = convertQty(qty, unit, item.unit || unit);
        if (item.kind === 'bottle' && ['ml', 'cl', 'l'].includes(String(unit).toLowerCase())) item.remainingMl = Math.max(0, (Number(item.remainingMl) || 0) - (convertQty(qty, unit, 'ml') || 0));
        else item.quantity = Math.max(0, Math.round(((Number(item.quantity) || 0) - (inStock ?? qty)) * 1000) / 1000);
        const reason = WASTE_REASONS.includes(action.reason) ? action.reason : 'Otro';
        this.state.waste = [{ id:String(action.id || `mer-${now}`).slice(0, 60), at:now, inventoryId:item.id, name:item.name, qty, unit, reason,
          note:String(action.note || '').slice(0, 200), cost: item.kind === 'bottle' && !inStock ? 0 : costOfQty(item, qty, unit) }, ...(this.state.waste || [])].slice(0, 500);
        break;
      }
      case 'priceAlert.dismiss': {
        this.state.priceAlerts = (this.state.priceAlerts || []).filter(a => a.id !== action.id);
        break;
      }
      case 'assistant.pending': {
        // Lo usa el asistente de WhatsApp: guarda la acción que espera un "sí".
        const phone = String(action.phone || '').replace(/\D/g, '').slice(0, 20); if (!phone) return 'Invalid phone';
        this.state.assistantPending = this.state.assistantPending || {};
        if (action.pending) this.state.assistantPending[phone] = { ...action.pending, expiresAt: now + 15 * 60 * 1000 };
        else delete this.state.assistantPending[phone];
        break;
      }
      case 'assistant.seen': {
        const id = String(action.id || '').slice(0, 120); if (!id) return 'Invalid id';
        this.state.assistantSeen = this.state.assistantSeen || [];
        if (this.state.assistantSeen.includes(id)) return 'Already handled';
        this.state.assistantSeen = [id, ...this.state.assistantSeen].slice(0, 100);
        break;
      }
      case 'ai.video.reserve': {
        // Cupo diario de vídeos con IA por restaurante (servicio de pago).
        const day = new Date(now).toISOString().slice(0, 10);
        const limit = Math.max(0, Number(this.state.settings?.aiVideoDailyLimit ?? DEFAULT_DAILY_AI_VIDEOS));
        const usage = this.state.aiVideoUsage?.day === day ? this.state.aiVideoUsage : { day, count:0 };
        if (usage.count >= limit) return `Se ha alcanzado el límite diario de ${limit} vídeos con IA.`;
        this.state.aiVideoUsage = { day, count: usage.count + 1 };
        break;
      }
      case 'settings.update': {
        const patch = action.patch;
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'Invalid settings';
        this.state.settings = this.state.settings || { instantPaymentAll:false };
        if ('instantPaymentAll' in patch) this.state.settings.instantPaymentAll = patch.instantPaymentAll === true;
        if ('targetFoodCostPct' in patch) this.state.settings.targetFoodCostPct = Math.max(5, Math.min(90, Number(patch.targetFoodCostPct) || 30));
        if ('assistantPhones' in patch) this.state.settings.assistantPhones = (Array.isArray(patch.assistantPhones) ? patch.assistantPhones : []).map(p => String(p).replace(/\D/g, '')).filter(p => p.length >= 8 && p.length <= 15).slice(0, 20);
        if ('aiVideoDailyLimit' in patch) this.state.settings.aiVideoDailyLimit = Math.max(0, Math.min(200, Math.round(Number(patch.aiVideoDailyLimit) || 0)));
        break;
      }
      case 'recipes.update':
        if (!Array.isArray(action.recipes)) return 'Invalid recipes';
        this.state.recipes = action.recipes.slice(0,500).map(recipe => ({id:String(recipe.id||'').slice(0,80),menuItemId:String(recipe.menuItemId||'').slice(0,80),name:String(recipe.name||'').slice(0,120),servings:Math.max(1,Number(recipe.servings)||1),preparationTime:Math.max(0,Number(recipe.preparationTime)||0),instructions:String(recipe.instructions||'').slice(0,5000),allergenVerified:recipe.allergenVerified===true,updatedAt:Number(recipe.updatedAt)||now,ingredients:Array.isArray(recipe.ingredients)?recipe.ingredients.slice(0,100).map(line=>({inventoryId:String(line.inventoryId||'').slice(0,80),quantity:Math.max(0,Number(line.quantity)||0),unit:String(line.unit||'g').slice(0,20)})):[]}));
        break;
      case 'expense.create': {
        const expense=action.expense;
        if(!expense || !String(expense.concept||'').trim() || !Number.isFinite(Number(expense.amount)) || Number(expense.amount)<=0) return 'Invalid expense';
        const method=['cash','card','transfer','other'].includes(expense.method)?expense.method:'other';
        const receipt=['invoice','receipt','note','none'].includes(expense.receipt)?expense.receipt:'none';
        this.state.expenses=this.state.expenses||[];
        const id=String(expense.id||crypto.randomUUID()).slice(0,80);
        if(this.state.expenses.some(e=>e.id===id)) return null; // reintento: el gasto sale de la caja una vez
        const saved={id,concept:String(expense.concept).slice(0,160),amount:Math.round(Number(expense.amount)*100)/100,date:String(expense.date||new Date(now).toISOString().slice(0,10)).slice(0,10),category:String(expense.category||'Otros').slice(0,60),supplier:String(expense.supplier||'').slice(0,120),method,receipt,receiptLabel:String(expense.receiptLabel||'Sin justificante').slice(0,60),note:String(expense.note||'').slice(0,500),createdAt:now};
        this.caja.expense(saved);
        this.state.expenses.unshift(saved);
        break;
      }
      case 'inventory.update':
        if (!Array.isArray(action.inventory)) return 'Invalid inventory';
        var inventoryBefore = this.state.inventory;
        this.state.inventory = action.inventory.slice(0,300).map(item => ({id:String(item.id).slice(0,40),name:String(item.name).slice(0,120),kind:item.kind==='bottle'?'bottle':'food',unit:String(item.unit||'unidades').slice(0,30),quantity:Number(item.quantity)||0,expiry:String(item.expiry||'').slice(0,10),opened:String(item.opened || '').slice(0,10),postOpenDays:Number(item.postOpenDays)||0,avgPerDay:Number(item.avgPerDay)||0,totalMl:Number(item.totalMl)||0,servingMl:Number(item.servingMl)||50,remainingMl:Number(item.remainingMl)||0,menuItemId:String(item.menuItemId||'').slice(0,80),consumptionMlPerSale:Number(item.consumptionMlPerSale)||Number(item.servingMl)||50,lot:String(item.lot||'').slice(0,60),barcode:String(item.barcode||'').slice(0,32),ingredients:String(item.ingredients||'').slice(0,5000),allergens:Array.isArray(item.allergens)?item.allergens.slice(0,14).map(a=>({id:String(a.id||'').slice(0,30),label:String(a.label||'').slice(0,100),source:'ingredients_text'})):[],allergenVerified:item.allergenVerified===true,costPerUnit:Number(item.costPerUnit)||0,costUnit:String(item.costUnit||'g').slice(0,20),avgWeeklyUse:Math.max(0,Number(item.avgWeeklyUse)||0),deliveryDays:Math.max(0,Math.min(90,Number(item.deliveryDays??7))),alertDays:Math.max(0,Math.min(60,Number(item.alertDays??2))),supplier:String(item.supplier||'').slice(0,120),minStock:Number(item.minStock)||0,yieldPct:Math.max(1,Math.min(100,Number(item.yieldPct)||100))}));
        this.addPriceAlerts(priceChanges(inventoryBefore, this.state.inventory, now));
        break;
      default: return 'Unsupported action';
    }
    this.state.updatedAt = now;
    return null;
  }

  // --- Kouzina Local: sincronización con el servidor del local ------------
  async handleHub(request, url) {
    const secret = String(this.env?.KOUZINA_HUB_SECRET || '');
    if (!secret) return json({error:'La nube no tiene configurado KOUZINA_HUB_SECRET'},503);
    if (!(await hubKeyValid(request.headers.get('x-kouzina-hub'), secret, shopOf(url)))) return json({error:'Clave del servidor local incorrecta'},401);
    if (url.pathname === '/api/hub/libro') return this.exclusive(() => this.caja.handleHub(request, url));
    if (url.pathname === '/api/hub/adopt' && request.method === 'POST') {
      // Alta del servidor local: se lleva el estado y el registro de facturas
      // de la nube y, desde ese momento, la nube deja de cobrar y de remitir.
      const invoices = [...(await this.ctx.storage.list({ prefix:'inv:' })).values()];
      this.state.hub = { managed:true, lastSnapshotAt:Date.now(), version:'' };
      await this.ctx.storage.put({ state:this.state, 'hub:inbox':[] });
      this.broadcast();
      return json({ state:this.state, invoices });
    }
    if (url.pathname === '/api/hub/inbox' && request.method === 'GET') { await this.caja.seen(); return json({ items:(await this.ctx.storage.get('hub:inbox')) || [] }); }
    if (url.pathname === '/api/hub/snapshot' && request.method === 'PUT') {
      let body; try { body = await request.json(); } catch (_) { return json({error:'Invalid JSON'},400); }
      if (!body?.state || !Array.isArray(body.state.orders) || !Array.isArray(body.state.menu)) return json({error:'Estado no válido'},400);
      return this.exclusive(async () => {
        const ack = new Set(Array.isArray(body.ack) ? body.ack : []);
        let inbox = ((await this.ctx.storage.get('hub:inbox')) || []).filter(item => !ack.has(item.id));
        this.state = { ...body.state, hub:{ managed:true, lastSnapshotAt:Date.now(), version:String(body.hub?.version || '') } };
        const ledger = this.state.libro ? {} : await this.caja.absorb(this.state);
        // Lo que llegó a la nube después de que el local leyera el buzón sigue visible.
        for (const item of inbox) { const copy = structuredClone(item.action); const snapshot = structuredClone(this.state); if (this.apply(copy)) this.state = snapshot; }
        await this.ctx.storage.put({ state:this.state, 'hub:inbox':inbox, ...ledger });
        await this.caja.seen();
        this.broadcast();
        return json({ ok:true, pending:inbox.length, libro:this.caja.totals() });
      });
    }
    if (url.pathname === '/api/hub/snapshot' && request.method === 'DELETE') {
      this.state.hub = { managed:false };
      delete this.state.libro; await this.caja.load(); // la web vuelve a mandar: sus cuentas son las de aquí
      return json({ ok:true });
    }
    return json({error:'Not found'},404);
  }

  // --- Remisión a la AEAT -------------------------------------------------
  aeatConfigProblem() {
    if (!this.env?.AEAT_CERT?.fetch) return 'Certificado de la AEAT no configurado (binding AEAT_CERT)';
    if (!nifValid(this.env.KOUZINA_PRODUCER_NIF)) return 'NIF del fabricante del software ausente o con la letra mal (KOUZINA_PRODUCER_NIF)';
    if (!this.env.KOUZINA_PRODUCER_NAME) return 'Falta la razón social del productor (KOUZINA_PRODUCER_NAME)';
    return '';
  }
  // Cuándo toca enviar a la AEAT: al cumplirse el tiempo de espera que ella fija o al acumular
  // 1000 registros, lo que ocurra antes. Tras un fallo se espera siempre. Y si falta el certificado
  // o los datos del fabricante, se vuelve a mirar cada diez minutos: sin esa pausa se intentaba
  // cientos de veces por segundo y las pantallas no dejaban de repintarse.
  submissionAt(now = Date.now()) {
    const flow = this.state.vfFlow, queued = this.state.vfQueue?.length || 0;
    if (!queued || flow?.paused) return Infinity;
    if (this.aeatConfigProblem()) return Math.max(now, Number(flow.checkedAt || 0) + CONFIG_RETRY_MS);
    return queued >= MAX_RECORDS_PER_SUBMISSION && !flow.attempts ? now : Math.max(now, Number(flow.nextAt || 0));
  }
  async scheduleSubmission() {
    // En la nube de un local con servidor propio, la remisión la hace el local.
    if (this.state.hub?.managed && !this.env?.KOUZINA_LOCAL) return;
    const times = [this.submissionAt()];
    // Sin remisión: resumen de eventos cada 6 horas de funcionamiento.
    if (this.sifActive()) times.push(Math.max(Date.now(), Number(this.state.sif.lastSummaryAt || 0) + SUMMARY_EVERY_MS));
    times.push(Math.max(Date.now(), this.link.nextAt()));
    const at = Math.min(...times);
    if (!Number.isFinite(at)) return;
    const current = await this.ctx.storage.getAlarm();
    if (current == null || current > at) await this.ctx.storage.setAlarm(at);
  }
  async alarm() {
    await this.ready;
    await this.sifMaintenance();
    // La alarma también la usa el enlace con Lovable: la AEAT solo cuando toca (control de flujo).
    if (this.submissionAt() <= Date.now() + 50) await this.submitPending();
    if (!this.link.active || this.link.nextAt() > Date.now() + 50) return this.scheduleSubmission();
    // La sincronización puede tardar: mientras tanto, lo de la AEAT sigue programado.
    const syncing = this.link.sync();
    await this.scheduleSubmission();
    await syncing;
    await this.scheduleSubmission();
  }

  // --- Modalidad sin remisión (no VERI*FACTU) ------------------------------
  sifActive() { return this.state.fiscal?.enabled && this.state.fiscal?.mode === 'noverifactu' && !(this.state.hub?.managed && !this.env?.KOUZINA_LOCAL); }
  sifOpts() {
    return { producer:{ nif:this.env?.KOUZINA_PRODUCER_NIF || '', name:this.env?.KOUZINA_PRODUCER_NAME || '' }, installationId:this.env?.KOUZINA_INSTALLATION_ID || this.ctx.id?.toString?.().slice(0, 20) || 'KH-1' };
  }
  addEvent(tipo, now, detalle = '') {
    const sif = this.state.sif, opts = this.sifOpts();
    sif.seq = (sif.seq || 0) + 1;
    const ev = createEvent({ tipo, now, obligado:this.state.fiscal, producer:opts.producer, sistema:SYSTEM_INFO, installationId:opts.installationId, prev:sif.lastEvent, seq:sif.seq, detalle });
    sif.lastEvent = { tipo:ev.tipo, fechaHoraHuso:ev.fechaHoraHuso, huella:ev.huella };
    if (tipo !== '10') sif.counts[tipo] = (sif.counts[tipo] || 0) + 1;
    sif.queue.push(`evt:${ev.id}`);
    (this.newEvents || (this.newEvents = [])).push(ev);
    return ev;
  }
  // Cada 6 horas: detección de anomalías (03/05, y 04/06 si las hay) y resumen (10).
  async sifMaintenance(now = Date.now()) {
    if (!this.sifActive() || now < Number(this.state.sif.lastSummaryAt || 0) + SUMMARY_EVERY_MS) return;
    const invoices = [...(await this.ctx.storage.list({ prefix:'inv:' })).values()].sort((a,b) => a.issuedAt - b.issuedAt || a.number - b.number);
    const events = [...(await this.ctx.storage.list({ prefix:'evt:' })).values()].sort((a,b) => a.seq - b.seq);
    this.newEvents = [];
    this.addEvent('03', now);
    const chain = verifyChain(invoices);
    if (!chain.ok) this.addEvent('04', now, `Cadena rota en ${chain.at}`);
    this.addEvent('05', now);
    const evChain = verifyEventChain(events);
    if (!evChain.ok) this.addEvent('06', now, `Cadena de eventos rota en ${evChain.at}`);
    const sif = this.state.sif;
    this.addEvent('10', now, summaryText(sif.counts, sif.invoicesSince));
    sif.counts = {}; sif.invoicesSince = 0; sif.lastSummaryAt = now;
    const entries = { state:this.state }; for (const ev of this.newEvents) entries[`evt:${ev.id}`] = ev; this.newEvents = [];
    await this.ctx.storage.put(entries);
    await this.signPending();
  }
  // Firma XAdES de los registros pendientes con el certificado del restaurante
  // (binding XADES, solo en el servidor del local).
  async signPending() {
    const sif = this.state.sif;
    if (!sif?.queue?.length || this.signing) return;
    if (!this.env?.XADES?.sign) {
      sif.lastError = 'Falta el certificado del restaurante para firmar los registros (Configuración → Hardware e impresoras → Conexión con la nube y AEAT).';
      await this.ctx.storage.put('state', this.state); this.broadcast(); return;
    }
    this.signing = true;
    try {
      const keys = sif.queue.slice(0, 200);
      const stored = await this.ctx.storage.get(keys);
      const updates = {}, done = new Set();
      for (const key of keys) {
        const rec = stored.get(key);
        if (!rec) { done.add(key); continue; }
        try {
          if (key.startsWith('inv:')) {
            rec.verifactu = { ...rec.verifactu, firmado:await this.env.XADES.sign(registroAltaFirmable(rec, this.sifOpts()), { now:rec.issuedAt }), estado:'firmado' };
            this.state.invoices = (this.state.invoices || []).map(inv => inv.numSerie === rec.numSerie ? { ...inv, verifactu:{ ...inv.verifactu, estado:'firmado' } } : inv);
          } else {
            rec.firmado = await this.env.XADES.sign(eventXml(rec), { now:rec.at }); rec.estado = 'firmado';
          }
          updates[key] = rec; done.add(key); sif.signed = (sif.signed || 0) + 1;
        } catch (error) { sif.lastError = `No se pudo firmar ${key.slice(4)}: ${error.message}`; break; }
      }
      sif.queue = sif.queue.filter(k => !done.has(k));
      if (done.size && sif.queue.length === 0) sif.lastError = '';
      await this.ctx.storage.put({ state:this.state, ...updates });
      this.broadcast();
    } finally { this.signing = false; }
  }
  async submitPending() {
    if (this.submitting || !this.state.vfQueue?.length || this.state.vfFlow.paused || (this.state.hub?.managed && !this.env?.KOUZINA_LOCAL)) return { ok:true, sent:0 };
    const problem = this.aeatConfigProblem();
    if (problem) {
      const flow = this.state.vfFlow, known = flow.lastError === problem;
      Object.assign(flow, { lastError:problem, checkedAt:Date.now() });
      await this.ctx.storage.put('state', this.state);
      if (!known) this.broadcast();
      return { ok:false, error:problem };
    }
    this.submitting = true;
    const batchIds = this.state.vfQueue.slice(0, MAX_RECORDS_PER_SUBMISSION);
    const stored = await this.ctx.storage.get(batchIds.map(id => `inv:${id}`));
    const batch = batchIds.map(id => stored.get(`inv:${id}`)).filter(Boolean);
    const fiscal = this.state.fiscal;
    const endpoint = AEAT_ENDPOINTS[(fiscal.entorno === 'produccion' ? 'produccion' : 'pruebas') + (this.env.AEAT_CERT_TYPE === 'sello' ? 'Sello' : '')];
    let outcome;
    try {
      const body = buildSubmission(batch, { obligado:fiscal, producer:{ nif:this.env.KOUZINA_PRODUCER_NIF, name:this.env.KOUZINA_PRODUCER_NAME }, installationId:this.env.KOUZINA_INSTALLATION_ID || this.ctx.id?.toString?.().slice(0, 20) || 'KH-1' });
      const response = await this.env.AEAT_CERT.fetch(endpoint, { method:'POST', headers:{ 'content-type':'text/xml; charset=utf-8', soapaction:'""' }, body, signal:AbortSignal.timeout(60000) });
      const text = await response.text();
      outcome = parseResponse(text);
      if (!outcome.fault && !response.ok) outcome = { fault:true, retry:response.status >= 500 || response.status === 429, code:`HTTP ${response.status}`, message:text.slice(0, 300) };
    } catch (error) {
      outcome = { fault:true, retry:true, code:'RED', message:error?.message || 'Sin conexión con la AEAT' };
    } finally {
      this.submitting = false;
    }
    // Releer tras la espera: otra petición pudo sustituir this.state entretanto.
    const now = Date.now(), flow = this.state.vfFlow;
    flow.lastSentAt = now;
    const updated = {};
    if (outcome.fault) {
      flow.lastError = `${outcome.code}: ${outcome.message}`.slice(0, 400);
      if (outcome.retry) {
        flow.attempts = (flow.attempts || 0) + 1;
        flow.nextAt = now + Math.min(15 * 60, INITIAL_WAIT_SECONDS * 2 ** Math.min(flow.attempts - 1, 4)) * 1000;
      } else {
        // Mensaje rechazado por esquema o cabecera: no reenviar igual en bucle.
        flow.paused = true;
        flow.nextAt = now + INITIAL_WAIT_SECONDS * 1000;
      }
    } else {
      flow.attempts = 0;
      flow.lastError = outcome.estadoEnvio === 'Correcto' ? '' : `Envío ${outcome.estadoEnvio || 'sin estado'}`;
      flow.waitSeconds = outcome.waitSeconds;
      flow.nextAt = now + outcome.waitSeconds * 1000;
      flow.lastCsv = outcome.csv;
      for (const invoice of batch) {
        const line = outcome.lines.find(l => l.numSerie === invoice.numSerie);
        if (!line) continue; // sin respuesta para este registro: sigue en cola
        invoice.verifactu = { ...invoice.verifactu, estado:lineStatus(line), codigoError:line.codigo || line.duplicado?.codigo || '', descripcionError:line.descripcion || line.duplicado?.descripcion || '', csv:outcome.csv, enviadoAt:now, intentos:(invoice.verifactu.intentos || 0) + 1 };
        updated[`inv:${invoice.numSerie}`] = invoice;
      }
      const done = new Set(Object.values(updated).map(inv => inv.numSerie));
      this.state.vfQueue = this.state.vfQueue.filter(id => !done.has(id));
      this.state.invoices = (this.state.invoices || []).map(inv => updated[`inv:${inv.numSerie}`] || inv);
    }
    await this.ctx.storage.put({ state:this.state, ...updated });
    this.broadcast();
    await this.scheduleSubmission();
    return { ok:!outcome.fault, sent:batch.length, accepted:Object.values(updated).filter(i => i.verifactu.estado !== 'rechazado').length, error:outcome.fault ? flow.lastError : '' };
  }

  // Tipo de IVA de un producto: el de su ficha o, si no tiene, el general del local.
  vatRateOf() {
    const own = new Map(this.state.menu.flatMap(cat => (cat.items || []).map(item => [item.id, Number(item.vatRate)])));
    const general = this.state.fiscal?.defaultVatRate ?? 10;
    return itemId => ([0,4,5,10,21].includes(own.get(itemId)) ? own.get(itemId) : general);
  }
  // Emite la factura simplificada (F2) y su registro VERI*FACTU encadenado.
  // Devuelve un mensaje de error si la facturación está activa pero no se puede
  // emitir: en ese caso el cobro se rechaza para no dejar ventas sin registrar.
  issueInvoice({ orders, total, method, tableId, discountPercent = 0, now, customer = null, lines: fixedLines = null, replaces = null }) {
    this.lastInvoice = null;
    const fiscal = this.state.fiscal;
    if (customer && !fiscal?.enabled) return 'Para emitir factura con datos del cliente, activa la facturación en Configuración → Facturación';
    if (!fiscal?.enabled) return null;
    if (!(Number(total) > 0)) return customer ? 'No se puede emitir una factura de 0 €' : null;
    const problems = fiscalProblems(fiscal);
    if (problems.length) return `No se puede facturar: ${problems.join(', ')}`;
    const lines = fixedLines || buildInvoiceLines(orders, Number(total), this.vatRateOf());
    const year = new Intl.DateTimeFormat('en-GB', { timeZone:'Europe/Madrid', year:'numeric' }).format(new Date(now));
    // Las facturas completas (F1) llevan su propia serie: la de las simplificadas + «F».
    const series = customer ? `${fiscal.series}F` : fiscal.series;
    const counterKey = `${series}${year}`;
    const counters = this.state.invoiceCounters || (this.state.invoiceCounters = {});
    const number = (Number(counters[counterKey]) || 0) + 1;
    const invoice = createSimplifiedInvoice({ fiscal, number, now, lines, method, tableId, orderIds:orders.map(o => o.id), discountPercent, prev:this.state.vfLast, customer, series, replaces });
    counters[counterKey] = number;
    this.state.vfLast = { huella:invoice.verifactu.huella, numSerie:invoice.numSerie, fecha:invoice.fecha };
    this.state.invoices = [invoice, ...(this.state.invoices || [])].slice(0, 40);
    (this.newInvoices || (this.newInvoices = [])).push(invoice);
    if (invoice.verifactu.modo === 'noverifactu') {
      // Sin remisión: no se envía; el registro se firma con el certificado del restaurante.
      this.state.sif.queue.push(`inv:${invoice.numSerie}`);
      this.state.sif.invoicesSince = (this.state.sif.invoicesSince || 0) + 1;
    } else {
      (this.state.vfQueue || (this.state.vfQueue = [])).push(invoice.numSerie);
      this.state.vfYear = madridYear(now);
    }
    this.lastInvoice = invoice;
    return null;
  }
  // Referencia a la factura recién emitida, para guardarla en el cobro.
  takeInvoiceRef() {
    const inv = this.lastInvoice; this.lastInvoice = null;
    return inv ? { invoice:{ numSerie:inv.numSerie, fecha:inv.fecha, tipo:inv.tipo, importeTotal:inv.importeTotal, lines:inv.lines, orderIds:inv.orderIds, ...(inv.customer ? { customerName:inv.customer.name } : {}) } } : {};
  }
  // Factura de un cobro ya hecho: si se emitió tique (F2), factura completa
  // en sustitución (F3) con los mismos importes; si no, factura completa (F1).
  invoiceFromPaid({ paidId, customer, now }) {
    const fiscal = this.state.fiscal;
    if (!fiscal?.enabled) return 'Para emitir facturas, activa la facturación en Configuración → Facturación';
    const ids = new Set();
    const group = this.state.paid.filter(p => p.id === paidId);
    const paid = group[0];
    if (!paid) return 'No se encontró el cobro';
    for (const p of group) for (const id of [p.id, ...(p.orderIds || [])]) ids.add(id);
    const all = this.state.paid.filter(p => ids.has(p.id) || (p.orderIds || []).some(id => ids.has(id)));
    if (this.state.orders.some(o => ids.has(o.id))) return 'Esa cuenta sigue abierta: termina de cobrarla y haz la factura';
    if (all.some(p => p.courtesy) || !(all.reduce((s, p) => s + Number(p.total || 0), 0) > 0)) return 'Una invitación no lleva factura';
    if (all.some(p => ['F1', 'F3'].includes(p.invoice?.tipo))) return `Ese cobro ya tiene factura (${all.find(p => ['F1','F3'].includes(p.invoice?.tipo)).invoice.numSerie})`;
    const overlaps = inv => (inv.orderIds || []).some(id => ids.has(id));
    const ticket = all.map(p => p.invoice).find(i => i?.tipo === 'F2') || (this.state.invoices || []).find(inv => inv.tipo === 'F2' && overlaps(inv));
    const tableId = paid.tableId;
    const method = [...new Set(all.map(p => p.method))].length > 1 ? 'Mixto' : paid.method;
    const err = ticket
      ? this.issueInvoice({ orders:(ticket.orderIds || [...ids]).map(id => ({ id })), total:ticket.importeTotal, method, tableId, now, customer, lines:ticket.lines, replaces:[{ numSerie:ticket.numSerie, fecha:ticket.fecha }] })
      : this.issueInvoice({ orders:[{ id:paid.id, items:all.filter(p => !p.partial || p.last).flatMap(p => p.items || []) }], total:round2(all.reduce((s, p) => s + Number(p.total || 0), 0)), method, tableId, now, customer, discountPercent:Number(paid.discountPercent) || 0 });
    if (err) return err;
    const ref = this.takeInvoiceRef();
    for (const p of all) Object.assign(p, ref);
    this.caja.paidChanged(all);
    return null;
  }

  // IA con la clave del restaurante (Claude, OpenAI o Gemini). La clave vive fuera de this.state.
  async handleAi(request, url) {
    const cfg = await loadAiConfig(this.ctx.storage);
    if (url.pathname === '/api/ai/config') {
      if (request.method === 'GET') return json(publicAiConfig(cfg, this.env));
      if (request.method !== 'POST') return json({ error:'Method not allowed' }, 405);
      const body = await request.json().catch(() => ({}));
      const next = body.clear === true ? null : sanitizeAiConfig(body, cfg || {});
      if (body.clear !== true && !next) return json({ error:'Elige el proveedor y pega la clave.' }, 400);
      if (next && body.test !== false) {
        try { await aiComplete({ cfg:next, env:this.env, system:'Responde solo con OK.', text:'Di OK', maxTokens:20 }); }
        catch (e) { return json({ error:e.message }, 400); }
      }
      await saveAiConfig(this.ctx.storage, next);
      return json(publicAiConfig(next, this.env));
    }
    if (request.method !== 'POST') return json({ error:'Method not allowed' }, 405);
    const env = this.env;
    if (url.pathname === '/api/ai/inventory') return handleInventoryVision(request, env, cfg);
    if (url.pathname === '/api/ai/albaran') return handleDeliveryNoteVision(request, env, cfg);
    if (url.pathname === '/api/ai/zina') return handleZinaAnalysis(await this.caja.stateWithSales(SALES_DAYS), env, cfg);
    return handleInsights(request, env, cfg);
  }

  // factor: parte del precio que se cobra (descuentos e invitaciones).
  consumeInventory(order, factor = 1) {
    if (this.link.active) return this.link.sale(order, factor, line => this.consumeLines([line]));
    this.consumeLines(order.items || []);
  }
  consumeLines(lines) {
    for (const line of lines) {
      // Con escandallo: cada venta descuenta sus ingredientes (stock teórico).
      const recipe=(this.state.recipes||[]).find(r=>r.menuItemId===line.itemId && (r.ingredients||[]).length);
      if (recipe) {
        for (const { item, field, qty } of recipeConsumption(recipe, this.state.inventory, Number(line.qty||1))) item[field]=Math.max(0,Math.round((Number(item[field]||0)-qty)*1000)/1000);
        const viaRecipe=new Set(recipe.ingredients.map(l=>l.inventoryId));
        for (const item of this.state.inventory.filter(i=>i.menuItemId===line.itemId && i.kind==='bottle' && !viaRecipe.has(i.id))) item.remainingMl=Math.max(0,Number(item.remainingMl||0)-Number(item.consumptionMlPerSale||item.servingMl||50)*Number(line.qty||1));
        continue;
      }
      const linked=this.state.inventory.filter(item=>item.menuItemId && item.menuItemId===line.itemId);
      for (const item of linked) {
        if (item.kind==='bottle') item.remainingMl=Math.max(0,Number(item.remainingMl||0)-Number(item.consumptionMlPerSale||item.servingMl||50)*Number(line.qty||1));
        else item.quantity=Math.max(0,Number(item.quantity||0)-Number(line.qty||1));
      }
    }
  }

  broadcast() { this.broadcastMessage({type:'state',state:this.state}); }
  broadcastMessage(data) {
    const message = JSON.stringify(data);
    for (const socket of this.ctx.getWebSockets()) {
      try { socket.send(message); } catch (_) {}
    }
  }

  webSocketMessage() {}
  webSocketClose() {}
  webSocketError() {}
}
