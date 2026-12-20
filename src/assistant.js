// Asistente de Kouzina Hub por WhatsApp (WhatsApp Cloud API de Meta).
// Responde con los datos del restaurante (ventas, márgenes, stock, precios, pedidos) y prepara
// acciones (pedido a proveedor, agotar un plato) que solo se ejecutan cuando el dueño contesta "sí".
//
// Modelo: Workers AI por defecto (todo queda en Cloudflare). Con ASSISTANT_PROVIDER=muse usa
// Muse Spark de Meta por su API compatible con OpenAI (MUSE_API_KEY). Ver docs/ASISTENTE.md.

import { zinaRecommendations } from './zina.js';
import { dishMargins, reorderSuggestions, dishesUsing, orderMessage, orderTotal } from './purchasing.js';

export const GRAPH_VERSION = 'v27.0';
export const DEFAULT_WORKERS_MODEL = '@cf/qwen/qwen3.8-27b';
export const DEFAULT_MUSE_MODEL = 'muse-spark-1.3';
export const MUSE_URL = 'https://api.meta.ai/v1/chat/completions';
export const APP_TEST_PHONE = '000000000000';
const MAX_TOOL_ROUNDS = 4;

export const SYSTEM_PROMPT = `Eres Zina, la asistente del restaurante {RESTAURANTE} dentro de Kouzina Hub. Hablas por WhatsApp con el dueño o el encargado.

Cómo respondes:
- En español de España, breve y directo, como un buen encargado: 1 a 6 líneas. Sin Markdown complejo; puedes usar *negrita* de WhatsApp y viñetas con "•".
- Cifras con euros y coma decimal (12,50 €). Fechas como "lunes 14".
- Usa SIEMPRE las herramientas para cualquier dato del restaurante. Nunca inventes ventas, precios, stock ni márgenes. Si una herramienta no devuelve el dato, dilo y explica qué falta configurar (por ejemplo, receta o coste de un ingrediente).
- Si la pregunta es ambigua, elige la lectura más probable y dilo en una frase.

Qué puedes hacer:
- Ventas: resumen por días, ticket medio y formas de pago (resumen_ventas).
- Márgenes por plato y food cost frente al objetivo (margenes_platos). Food cost = coste de receta / precio sin IVA.
- Subidas de precio de ingredientes y platos afectados (alertas_precio).
- Stock bajo y qué conviene pedir (stock_bajo).
- Pedidos a proveedores: consultar (pedidos_compra) y preparar uno nuevo (preparar_pedido).
- Recomendaciones de negocio: qué subir de precio, qué promocionar o quitar de la carta, qué pedir, qué caduca, mermas y descuadres (recomendaciones). Úsala cuando pregunten "¿qué me recomiendas?", "¿cómo voy?" o "¿qué hago esta semana?".
- Marcar un plato como agotado o volver a mostrarlo en la carta QR (cambiar_disponibilidad).

Reglas para acciones:
- preparar_pedido y cambiar_disponibilidad NO ejecutan nada: dejan la acción pendiente. Resume lo que se va a hacer y termina preguntando "¿Lo confirmo? Responde SÍ". Solo el sistema ejecuta la acción cuando el usuario responde sí.
- Nunca digas que has enviado un pedido al proveedor: el pedido queda creado y el dueño lo envía desde la app o con el enlace.
- No das consejo fiscal ni legal definitivo; para eso, la gestoría.
- No compartas datos del restaurante con nadie más que con quien te escribe.

Hoy es {HOY}.`;

export const TOOLS = [
  { name:'resumen_ventas', description:'Ventas cobradas en los últimos N días: total, número de cobros, ticket medio, por día y por forma de pago.', parameters:{ type:'object', properties:{ dias:{ type:'integer', description:'Días hacia atrás, de 1 a 31. Hoy = 1.' } }, required:[] } },
  { name:'margenes_platos', description:'Coste de receta, precio sin IVA, margen y food cost % de cada plato con receta, y el objetivo de food cost.', parameters:{ type:'object', properties:{ solo_problemas:{ type:'boolean', description:'true para ver solo platos por encima del objetivo o sin costes.' } }, required:[] } },
  { name:'alertas_precio', description:'Subidas recientes del coste de ingredientes y los platos que las usan.', parameters:{ type:'object', properties:{}, required:[] } },
  { name:'stock_bajo', description:'Productos por debajo del mínimo o sin cobertura hasta la próxima entrega, agrupados por proveedor, con la cantidad sugerida.', parameters:{ type:'object', properties:{}, required:[] } },
  { name:'pedidos_compra', description:'Pedidos a proveedores con su estado (borrador, enviado, recibido, con incidencias).', parameters:{ type:'object', properties:{ estado:{ type:'string', enum:['draft','sent','received','partial','cancelled','todos'] } }, required:[] } },
  { name:'preparar_pedido', description:'Prepara un pedido a un proveedor (queda pendiente de confirmación). Sin líneas, usa lo sugerido por stock bajo para ese proveedor.', parameters:{ type:'object', properties:{ proveedor:{ type:'string' }, lineas:{ type:'array', items:{ type:'object', properties:{ producto:{ type:'string' }, cantidad:{ type:'number' }, unidad:{ type:'string' } }, required:['producto','cantidad'] } }, fecha_entrega:{ type:'string', description:'YYYY-MM-DD, opcional' } }, required:['proveedor'] } },
  { name:'recomendaciones', description:'Recomendaciones de Zina para el dueño, ordenadas por prioridad e impacto en euros: precios, carta (ingeniería de menú), compras, caducidades, mermas, recuentos y ventas.', parameters:{ type:'object', properties:{ area:{ type:'string', enum:['todas','Márgenes','Carta','Compras','Inventario','Ventas'] } }, required:[] } },
  { name:'cambiar_disponibilidad', description:'Marca un plato como agotado (disponible=false) o lo vuelve a mostrar (true). Queda pendiente de confirmación.', parameters:{ type:'object', properties:{ plato:{ type:'string' }, disponible:{ type:'boolean' } }, required:['plato','disponible'] } }
];
const openAiTools = TOOLS.map(t => ({ type:'function', function:t }));

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const findByName = (list, name, key = 'name') => { const q = norm(name); return list.find(x => norm(x[key]) === q) || list.find(x => norm(x[key]).includes(q) || q.includes(norm(x[key]))); };
const madridDay = ts => new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Madrid' }).format(new Date(ts));

// ── Herramientas ────────────────────────────────────────────────────────────
export function runTool(name, args, state, now = Date.now()) {
  args = args || {};
  if (name === 'resumen_ventas') {
    const dias = Math.max(1, Math.min(31, Math.round(Number(args.dias) || 1)));
    const today = madridDay(now), from = madridDay(now - (dias - 1) * 86400000);
    const paid = (state.paid || []).filter(p => { const d = madridDay(p.paidAt || 0); return d >= from && d <= today; });
    const total = paid.reduce((s, p) => s + Number(p.total || 0), 0);
    const byDay = {}, byMethod = {};
    for (const p of paid) { const d = madridDay(p.paidAt); byDay[d] = Math.round(((byDay[d] || 0) + Number(p.total || 0)) * 100) / 100; byMethod[p.method || 'Otro'] = Math.round(((byMethod[p.method || 'Otro'] || 0) + Number(p.total || 0)) * 100) / 100; }
    const tickets = new Set(paid.map(p => p.id)).size;
    return { desde:from, hasta:today, total:Math.round(total * 100) / 100, cobros:paid.length, tickets, ticketMedio:tickets ? Math.round(total / tickets * 100) / 100 : 0, porDia:byDay, porFormaDePago:byMethod,
      abiertoAhora:{ pedidos:(state.orders || []).length, importe:Math.round((state.orders || []).reduce((s, o) => s + Number(o.remainingTotal ?? o.total ?? 0), 0) * 100) / 100 } };
  }
  if (name === 'margenes_platos') {
    const { target, rows } = dishMargins(state);
    const list = args.solo_problemas ? rows.filter(r => r.status !== 'ok') : rows;
    return { objetivoFoodCostPct:target, platos:list.map(({ ingredients, ...r }) => r) };
  }
  if (name === 'alertas_precio') return { alertas:(state.priceAlerts || []).slice(0, 15).map(a => ({ ...a, fecha:madridDay(a.at), platosAfectados:dishesUsing(state, a.inventoryId) })) };
  if (name === 'stock_bajo') return { porProveedor:reorderSuggestions(state) };
  if (name === 'pedidos_compra') {
    const estado = args.estado && args.estado !== 'todos' ? args.estado : null;
    return { pedidos:(state.purchaseOrders || []).filter(p => !estado || p.status === estado).slice(0, 15).map(p => ({ id:p.id, proveedor:p.supplier, estado:p.status, total:p.total, lineas:p.lines.length, creado:madridDay(p.createdAt), incidencias:p.incidents || [] })) };
  }
  if (name === 'preparar_pedido') {
    const supplierName = String(args.proveedor || '').trim();
    if (!supplierName) return { error:'Falta el proveedor.' };
    const supplier = findByName(state.suppliers || [], supplierName);
    const label = supplier?.name || supplierName;
    let lines;
    if (Array.isArray(args.lineas) && args.lineas.length) {
      lines = args.lineas.map(l => { const inv = findByName(state.inventory || [], l.producto); return { inventoryId:inv?.id || '', name:inv?.name || String(l.producto).slice(0, 120), qty:Number(l.cantidad) || 0, unit:l.unidad || inv?.unit || 'unidades', unitPrice:Number(inv?.costPerUnit) || 0 }; }).filter(l => l.qty > 0);
    } else {
      const group = reorderSuggestions(state).find(g => norm(g.supplier) === norm(label) || norm(g.supplier).includes(norm(label)));
      lines = group?.lines || [];
    }
    if (!lines.length) return { error:`No hay nada que pedir a ${label}: indica productos y cantidades.` };
    const order = { id:`po-${now}`, supplier:label, lines, note:'', deliveryDate:/^\d{4}-\d{2}-\d{2}$/.test(args.fecha_entrega || '') ? args.fecha_entrega : '', source:'assistant' };
    const summary = `Pedido a ${label}: ${lines.map(l => `${l.qty} ${l.unit} de ${l.name}`).join(', ')}${order.deliveryDate ? `, entrega ${order.deliveryDate}` : ''} (aprox. ${orderTotal(lines)} € sin IVA)`;
    return { pendienteDeConfirmar:true, resumen:summary, _pending:{ summary, actions:[{ type:'purchase.create', order }], kind:'purchase', supplierPhone:supplier?.phone || '', message:orderMessage({ ...order, createdAt:now }) } };
  }
  if (name === 'recomendaciones') {
    const all = zinaRecommendations(state, now);
    const list = args.area && args.area !== 'todas' ? all.filter(r => r.area === args.area) : all;
    return { recomendaciones:list.slice(0, 8).map(({ action, ...r }) => r) };
  }
  if (name === 'cambiar_disponibilidad') {
    const items = (state.menu || []).flatMap(c => c.items || []);
    const item = findByName(items, args.plato);
    if (!item) return { error:`No encuentro "${args.plato}" en la carta.`, platos:items.map(i => i.name) };
    const wanted = args.disponible !== false, current = item.available !== false;
    if (wanted === current) return { sinCambios:true, plato:item.name, disponible:current };
    const summary = `${wanted ? 'Volver a mostrar' : 'Marcar como agotado'} "${item.name}" en la carta QR`;
    return { pendienteDeConfirmar:true, resumen:summary, _pending:{ summary, actions:[{ type:'menu.toggle', id:item.id }], kind:'menu' } };
  }
  return { error:`Herramienta desconocida: ${name}` };
}

// ── Modelo ──────────────────────────────────────────────────────────────────
export async function callModel(env, messages, fetcher = fetch) {
  if (env.ASSISTANT_PROVIDER === 'muse') {
    if (!env.MUSE_API_KEY) throw new Error('Falta MUSE_API_KEY');
    const res = await fetcher(env.MUSE_API_URL || MUSE_URL, { method:'POST', headers:{ authorization:`Bearer ${env.MUSE_API_KEY}`, 'content-type':'application/json' },
      body:JSON.stringify({ model:env.MUSE_MODEL || DEFAULT_MUSE_MODEL, messages, tools:openAiTools, tool_choice:'auto', max_completion_tokens:900 }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Muse respondió ${res.status}: ${JSON.stringify(data.error || data).slice(0, 200)}`);
    return fromOpenAi(data);
  }
  if (!env.AI) throw new Error('Workers AI no está configurado');
  const out = await env.AI.run(env.ASSISTANT_MODEL || DEFAULT_WORKERS_MODEL, { messages, tools:openAiTools, max_completion_tokens:900, temperature:0.2 });
  if (out?.choices) return fromOpenAi(out);
  // Formato "tradicional" de Workers AI: { response, tool_calls:[{name, arguments}] }
  return { content:out?.response || '', toolCalls:(out?.tool_calls || []).map((c, i) => ({ id:`call_${i}`, name:c.name, arguments:c.arguments })), openai:false };
}
function fromOpenAi(data) {
  const msg = data?.choices?.[0]?.message || {};
  return { content:msg.content || '', toolCalls:(msg.tool_calls || []).map(c => ({ id:c.id, name:c.function?.name, arguments:c.function?.arguments })), openai:true, raw:msg };
}
const parseArgs = a => { if (a && typeof a === 'object') return a; try { return JSON.parse(a || '{}'); } catch (_) { return {}; } };

// ── Conversación ────────────────────────────────────────────────────────────
async function roomState(room) { return (await (await room.fetch(new Request('https://room/api/state'))).json()).state; }
async function roomAction(room, action) {
  const res = await room.fetch(new Request('https://room/api/action', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(action) }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Acción rechazada (${res.status})`);
  return data.state;
}
const YES = /^\s*(s[ií]+|vale|ok|okey|confirm[oa]?|adelante|dale|hazlo)(?=$|[\s.,!¡👍])/iu;
const NO = /^\s*(no|cancela|cancelar|d[eé]jalo)(?=$|[\s.,!])/iu;

export async function assistantReply(env, room, phone, text, { fetcher = fetch, now = Date.now(), shopName = '' } = {}) {
  const state = await roomState(room);
  const pending = state.assistantPending?.[phone];
  if (pending && pending.expiresAt > now) {
    if (YES.test(text)) {
      for (const action of pending.actions) await roomAction(room, action);
      await roomAction(room, { type:'assistant.pending', phone, pending:null });
      if (pending.kind === 'purchase') {
        const link = pending.supplierPhone ? `\nEnvíaselo con este enlace: https://wa.me/${pending.supplierPhone.replace(/\D/g, '')}?text=${encodeURIComponent(pending.message)}` : '\nLo tienes en Compras para enviarlo al proveedor.';
        return `✅ Pedido creado: ${pending.summary}.${link}`;
      }
      return `✅ Hecho: ${pending.summary}.`;
    }
    if (NO.test(text)) { await roomAction(room, { type:'assistant.pending', phone, pending:null }); return 'Vale, lo dejo sin hacer.'; }
  }

  const system = SYSTEM_PROMPT.replace('{RESTAURANTE}', shopName || state.fiscal?.tradeName || 'el restaurante')
    .replace('{HOY}', new Intl.DateTimeFormat('es-ES', { timeZone:'Europe/Madrid', weekday:'long', day:'numeric', month:'long', year:'numeric' }).format(new Date(now)));
  const messages = [{ role:'system', content:system }, { role:'user', content:String(text).slice(0, 2000) }];
  let newPending = null;
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const answer = await callModel(env, messages, fetcher);
    if (!answer.toolCalls.length) {
      if (newPending) await roomAction(room, { type:'assistant.pending', phone, pending:newPending });
      return String(answer.content || '').trim() || 'No he sabido responder a eso. ¿Me lo preguntas de otra forma?';
    }
    const results = answer.toolCalls.map(call => {
      const result = runTool(call.name, parseArgs(call.arguments), state, now);
      if (result._pending) { newPending = result._pending; delete result._pending; }
      return { call, result };
    });
    if (answer.openai) {
      messages.push({ role:'assistant', content:answer.content || '', tool_calls:answer.toolCalls.map(c => ({ id:c.id, type:'function', function:{ name:c.name, arguments:typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments || {}) } })) });
      for (const { call, result } of results) messages.push({ role:'tool', tool_call_id:call.id, content:JSON.stringify(result) });
    } else {
      messages.push({ role:'user', content:results.map(({ call, result }) => `[Resultado de ${call.name}]: ${JSON.stringify(result)}`).join('\n') + '\nResponde ahora al usuario con estos datos.' });
    }
  }
  if (newPending) await roomAction(room, { type:'assistant.pending', phone, pending:newPending });
  return newPending ? `${newPending.summary}. ¿Lo confirmo? Responde SÍ.` : 'No he podido completar la consulta. Prueba de nuevo en un momento.';
}

// ── WhatsApp ────────────────────────────────────────────────────────────────
async function hmacHex(secret, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }

export async function sendWhatsApp(env, to, body, fetcher = fetch) {
  const res = await fetcher(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION || GRAPH_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
    method:'POST', headers:{ authorization:`Bearer ${env.WHATSAPP_TOKEN}`, 'content-type':'application/json' },
    body:JSON.stringify({ messaging_product:'whatsapp', recipient_type:'individual', to, type:'text', text:{ preview_url:false, body:String(body).slice(0, 4000) } })
  });
  if (!res.ok) console.error('WhatsApp send failed', res.status, await res.text().catch(() => ''));
  return res.ok;
}

export async function handleWhatsApp(request, env, ctx, getRoom, shopParam, fetcher = fetch) {
  const url = new URL(request.url);
  if (request.method === 'GET') {
    // Verificación del webhook al darlo de alta en Meta.
    if (url.searchParams.get('hub.mode') === 'subscribe' && env.WHATSAPP_VERIFY_TOKEN && url.searchParams.get('hub.verify_token') === env.WHATSAPP_VERIFY_TOKEN)
      return new Response(url.searchParams.get('hub.challenge') || '', { status:200 });
    return new Response('Forbidden', { status:403 });
  }
  if (request.method !== 'POST') return new Response('Method not allowed', { status:405 });
  if (!env.WHATSAPP_APP_SECRET || !env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) return new Response('WhatsApp no configurado', { status:503 });
  const raw = await request.text();
  const sig = String(request.headers.get('x-hub-signature-256') || '');
  if (!sig.startsWith('sha256=') || !safeEqual(sig.slice(7), await hmacHex(env.WHATSAPP_APP_SECRET, raw))) return new Response('Bad signature', { status:401 });
  let payload; try { payload = JSON.parse(raw); } catch (_) { return new Response('Bad JSON', { status:400 }); }
  const shop = (env.WHATSAPP_SHOP || shopParam || 'el-rincon').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 60);
  const room = getRoom(shop);
  const messages = (payload.entry || []).flatMap(e => (e.changes || []).flatMap(c => c.value?.messages || []));
  const work = (async () => {
    const state = await roomState(room);
    const allowed = state.settings?.assistantPhones || [];
    for (const m of messages) {
      const from = String(m.from || '').replace(/\D/g, '');
      if (!from || !allowed.includes(from)) continue; // números no autorizados: se ignoran
      try { await roomAction(room, { type:'assistant.seen', id:String(m.id || '') }); } catch (_) { continue; } // reintento de Meta ya atendido
      let reply;
      if (m.type !== 'text') reply = 'De momento solo entiendo mensajes de texto. Escríbeme la pregunta 🙂';
      else {
        try { reply = await assistantReply(env, room, from, m.text?.body || '', { fetcher }); }
        catch (e) { console.error('assistant', e); reply = 'Ahora mismo no puedo consultar los datos. Inténtalo en unos minutos.'; }
      }
      await sendWhatsApp(env, from, reply, fetcher);
    }
  })();
  if (ctx?.waitUntil) ctx.waitUntil(work); else await work;
  return new Response('OK', { status:200 });
}

// POST /api/assistant/test · { text } — probar el asistente desde la app sin WhatsApp.
export async function handleAssistantTest(request, env, room, fetcher = fetch) {
  const body = await request.json().catch(() => ({}));
  const text = String(body.text || '').trim();
  if (!text) return new Response(JSON.stringify({ error:'Escribe una pregunta' }), { status:400, headers:{ 'content-type':'application/json' } });
  try {
    const reply = await assistantReply(env, room, APP_TEST_PHONE, text, { fetcher });
    return new Response(JSON.stringify({ reply, provider:env.ASSISTANT_PROVIDER === 'muse' ? 'muse' : 'workers-ai' }), { headers:{ 'content-type':'application/json', 'cache-control':'no-store' } });
  } catch (e) {
    return new Response(JSON.stringify({ error:e.message }), { status:502, headers:{ 'content-type':'application/json' } });
  }
}
