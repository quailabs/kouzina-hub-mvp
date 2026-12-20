// Zina: recomendaciones para el dueño a partir de inventario, compras, ventas y escandallos.
// Son reglas con datos reales (no IA): cada una dice qué hacer, por qué y cuánto dinero hay en juego.
// La IA (con la clave del restaurante) solo las redacta en un análisis si el dueño lo pide.
import { dishMargins, menuEngineering, reorderSuggestions, dishesUsing, stockValue, itemValue, MENU_CLASS, salesByItem } from './purchasing.js';

const DAY = 86400000;
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const eur = n => `${r2(n).toFixed(2).replace('.', ',')} €`;
const pctTxt = n => `${String(Math.round(n * 10) / 10).replace('.', ',')} %`;
const madridDay = ts => new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Madrid' }).format(new Date(ts));
const WEEKDAY = ['D', 'L', 'M', 'X', 'J', 'V', 'S'];

function effectiveExpiry(item) {
  const dates = [item.expiry].filter(Boolean);
  if (item.opened && Number(item.postOpenDays) > 0) { const d = new Date(item.opened + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + Number(item.postOpenDays)); dates.push(d.toISOString().slice(0, 10)); }
  return dates.sort()[0] || '';
}
const revenue = (paid, from, to) => (paid || []).filter(p => { const t = Number(p.paidAt || 0); return t >= from && t < to; }).reduce((s, p) => s + Number(p.total || 0), 0);

// Devuelve [{ id, priority (1 alta · 2 media · 3 info), area, title, detail, impact (€ aprox.), action? }]
export function zinaRecommendations(state, now = Date.now()) {
  const recs = [];
  const add = r => recs.push(r);
  const inventory = state.inventory || [];
  const { target, rows } = dishMargins(state);
  const eng = menuEngineering(state, 30, now);
  const sold = salesByItem(state, 30, now);
  const soldOf = id => sold[id] || 0;

  // 1) Platos por encima del food cost objetivo → precio sugerido
  for (const r of rows.filter(x => x.status === 'alto')) {
    const extra = r.suggestedPrice && r.suggestedPrice > r.price ? r.suggestedPrice - r.price : 0;
    add({ id:`fc-${r.id}`, priority: r.foodCostPct > target + 10 ? 1 : 2, area:'Márgenes',
      title:`${r.name}: food cost del ${pctTxt(r.foodCostPct)} (objetivo ${target} %)`,
      detail: extra ? `Súbelo de ${eur(r.price)} a ${eur(r.suggestedPrice)} o reduce la ración o el ingrediente más caro.` : 'Revisa la ración o el ingrediente más caro.',
      impact: r2(extra / (1 + (r.vat ?? 10) / 100) * soldOf(r.id)), action:{ type:'recipe', menuItemId:r.id } });
  }
  // 2) Ingeniería de menú (últimos 30 días)
  for (const r of eng.rows.filter(x => x.klass)) {
    if (r.klass === 'perro') add({ id:`eng-${r.id}`, priority:2, area:'Carta', title:`${r.name} es un «${MENU_CLASS.perro}»`,
      detail:`Se vende poco (${r.sold} en 30 días) y deja poco margen (${eur(r.margin)}). Plantéate quitarlo o rehacerlo.`, impact:0, action:{ type:'recipe', menuItemId:r.id } });
    if (r.klass === 'puzzle') add({ id:`eng-${r.id}`, priority:2, area:'Carta', title:`Promociona ${r.name}`,
      detail:`Deja buen margen (${eur(r.margin)} por plato) pero se vende poco (${r.sold} en 30 días). Ponlo arriba en la carta, como sugerencia del día o que el equipo lo recomiende.`, impact:r2(r.margin * Math.max(5, r.sold)) });
    if (r.klass === 'caballo') add({ id:`eng-${r.id}`, priority:2, area:'Carta', title:`${r.name} se vende mucho pero deja poco`,
      detail:`${r.sold} vendidos en 30 días con ${eur(r.margin)} de margen. Subir 0,50 € serían unos ${eur(0.5 / 1.1 * r.sold)} más al mes; o ajusta la ración.`, impact:r2(0.5 / 1.1 * r.sold) });
    if (r.klass === 'estrella') add({ id:`eng-${r.id}`, priority:3, area:'Carta', title:`${r.name} es tu estrella`,
      detail:`Se vende mucho y deja buen margen (${eur(r.contribution)} en 30 días). No le toques el precio y cuida que nunca falte.`, impact:0 });
  }
  // 3) Platos que se venden sin escandallo o con costes sin poner
  for (const r of rows.filter(x => x.status === 'sin-receta' && soldOf(x.id) >= 5).sort((a, b) => soldOf(b.id) - soldOf(a.id)).slice(0, 5))
    add({ id:`norec-${r.id}`, priority:2, area:'Márgenes', title:`Escandalla ${r.name}`, detail:`Has vendido ${soldOf(r.id)} en 30 días y no sabemos cuánto te deja.`, impact:0, action:{ type:'recipe', menuItemId:r.id } });
  const missing = [...new Set(rows.filter(x => x.status === 'faltan-costes').flatMap(x => x.missing))];
  if (missing.length) add({ id:'nocost', priority:2, area:'Márgenes', title:`Faltan costes de ${missing.length} ingrediente${missing.length > 1 ? 's' : ''}`,
    detail:`${missing.slice(0, 6).join(', ')}. Registra un albarán o pon el precio en Inventario para calcular el margen.`, impact:0 });

  // 4) Subidas de precio de los últimos 30 días que tocan platos
  for (const a of (state.priceAlerts || []).filter(a => now - Number(a.at || 0) < 30 * DAY).slice(0, 6)) {
    const dishes = dishesUsing(state, a.inventoryId);
    if (!dishes.length) continue;
    add({ id:`pa-${a.id}`, priority: a.pct >= 10 ? 1 : 2, area:'Compras', title:`${a.name} ha subido un ${pctTxt(a.pct)}`,
      detail:`Afecta a ${dishes.slice(0, 4).join(', ')}. Pide precio a otro proveedor o revisa el PVP${a.supplier ? ` (proveedor: ${a.supplier})` : ''}.`, impact:0 });
  }

  // 5) Qué pedir hoy
  const today = WEEKDAY[new Date(now).getDay()];
  for (const g of reorderSuggestions(state)) {
    const sup = (state.suppliers || []).find(s => s.name.toLowerCase() === g.supplier.toLowerCase());
    const days = String(sup?.orderDays || '').toUpperCase().split(/[\s,;/]+/).filter(Boolean);
    const total = g.lines.reduce((s, l) => s + l.qty * (l.unitPrice || 0), 0);
    const below = sup?.minOrder > 0 && total < sup.minOrder;
    add({ id:`buy-${g.supplier}`, priority: g.lines.some(l => l.stock <= 0) ? 1 : 2, area:'Compras',
      title:`Pedido a ${g.supplier}${days.length ? (days.includes(today) ? ' (hoy toca)' : ` (días de pedido: ${days.join(', ')})`) : ''}`,
      detail:`${g.lines.map(l => `${l.qty} ${l.unit} de ${l.name}`).slice(0, 6).join(', ')}.${below ? ` No llega al pedido mínimo de ${eur(sup.minOrder)} (${eur(total)}): añade algo que vayas a usar.` : ''}`,
      impact:0, action:{ type:'order', supplier:g.supplier } });
  }
  // 6) Pedidos enviados que no se han recibido
  for (const o of (state.purchaseOrders || []).filter(o => o.status === 'sent' && now - Number(o.sentAt || o.createdAt) > 2 * DAY).slice(0, 3))
    add({ id:`late-${o.id}`, priority:2, area:'Compras', title:`¿Llegó el pedido a ${o.supplier}?`, detail:`Lo enviaste el ${madridDay(o.sentAt || o.createdAt)} y no está recibido. Recíbelo con el albarán para que cuadre el stock.`, impact:0 });

  // 7) Caducidades: dar salida antes de tirar
  for (const i of inventory.filter(i => Number(i.quantity) > 0 && effectiveExpiry(i))) {
    const days = Math.ceil((new Date(effectiveExpiry(i) + 'T23:59:59Z') - now) / DAY);
    if (days > 3) continue;
    const dishes = dishesUsing(state, i.id);
    add({ id:`exp-${i.id}`, priority:1, area:'Inventario', title: days < 0 ? `${i.name} está caducado` : `${i.name} caduca ${days === 0 ? 'hoy' : `en ${days} día${days > 1 ? 's' : ''}`}`,
      detail: days < 0 ? 'Retíralo y regístralo como merma.' : dishes.length ? `Dale salida con ${dishes.slice(0, 3).join(', ')} como sugerencia del día.` : 'Úsalo en una sugerencia del día o en la comida del personal.',
      impact:r2(itemValue(i)) });
  }
  // 8) Exceso de stock (dinero parado)
  for (const i of inventory) {
    const weekly = Number(i.avgWeeklyUse) || 0, qty = Number(i.quantity) || 0;
    if (weekly <= 0 || qty <= 0) continue;
    const days = qty / (weekly / 7), value = itemValue(i);
    if (days > 30 && value > 30) add({ id:`over-${i.id}`, priority:3, area:'Inventario', title:`Tienes ${i.name} para ${Math.round(days)} días`, detail:`Son ${eur(value)} parados en el almacén. No lo pidas hasta que baje.`, impact:r2(value) });
  }
  // 9) Mermas del mes
  const waste = (state.waste || []).filter(w => now - Number(w.at) < 30 * DAY);
  const wasteCost = waste.reduce((s, w) => s + Number(w.cost || 0), 0);
  if (wasteCost > 0) {
    const byItem = {}; for (const w of waste) byItem[w.name] = (byItem[w.name] || 0) + Number(w.cost || 0);
    const byReason = {}; for (const w of waste) byReason[w.reason] = (byReason[w.reason] || 0) + Number(w.cost || 0);
    const [topItem, topCost] = Object.entries(byItem).sort((a, b) => b[1] - a[1])[0];
    const [topReason] = Object.entries(byReason).sort((a, b) => b[1] - a[1])[0];
    const sales = revenue(state.paid, now - 30 * DAY, now);
    add({ id:'waste', priority: sales > 0 && wasteCost / sales > 0.02 ? 1 : 2, area:'Inventario', title:`Mermas: ${eur(wasteCost)} en 30 días${sales > 0 ? ` (${pctTxt(wasteCost / sales * 100)} de las ventas)` : ''}`,
      detail:`La mayor es ${topItem} (${eur(topCost)}). Motivo más frecuente: ${topReason.toLowerCase()}. Ajusta cantidades de pedido o raciones.`, impact:r2(wasteCost) });
  }
  // 10) Último recuento: lo que falta frente al stock teórico
  const count = (state.stockCounts || [])[0];
  if (count && now - count.at < 45 * DAY && count.diffValue < -10) {
    const worst = count.lines.filter(l => l.value < 0).sort((a, b) => a.value - b.value).slice(0, 3);
    add({ id:`count-${count.id}`, priority:1, area:'Inventario', title:`Descuadre de ${eur(-count.diffValue)} en el último recuento`,
      detail:`Falta sobre todo ${worst.map(l => `${l.name} (${eur(-l.value)})`).join(', ')}. Revisa raciones, invitaciones sin marcar y que las recetas estén bien escandalladas.`, impact:r2(-count.diffValue) });
  }
  // 11) Tendencia de ventas semana contra semana
  const thisWeek = revenue(state.paid, now - 7 * DAY, now), lastWeek = revenue(state.paid, now - 14 * DAY, now - 7 * DAY);
  if (lastWeek > 100) {
    const ch = (thisWeek - lastWeek) / lastWeek * 100;
    if (ch <= -15) add({ id:'trend', priority:2, area:'Ventas', title:`Las ventas bajan un ${pctTxt(-ch)} esta semana`, detail:`${eur(thisWeek)} frente a ${eur(lastWeek)} la anterior. Lanza una oferta a la tarjeta de fidelidad o refuerza el plato del día.`, impact:r2(lastWeek - thisWeek) });
    if (ch >= 15) add({ id:'trend', priority:3, area:'Ventas', title:`Las ventas suben un ${pctTxt(ch)} esta semana`, detail:`${eur(thisWeek)} frente a ${eur(lastWeek)}. Revisa que el stock acompañe para no quedarte sin estrellas.`, impact:0 });
  }
  // 12) Compras del mes frente a ventas (food cost real aproximado)
  const month = madridDay(now).slice(0, 7);
  const bought = (state.deliveryNotes || []).filter(n => String(n.date).slice(0, 7) === month).reduce((s, n) => s + Number(n.total || 0), 0);
  const monthSales = (state.paid || []).filter(p => madridDay(p.paidAt || 0).slice(0, 7) === month).reduce((s, p) => s + Number(p.total || 0), 0) / 1.1;
  if (bought > 0 && monthSales > 300) {
    const real = bought / monthSales * 100;
    if (real > target + 5) add({ id:'realfc', priority:2, area:'Compras', title:`Este mes compras el ${pctTxt(real)} de lo que vendes`, detail:`${eur(bought)} en albaranes frente a ${eur(monthSales)} de ventas sin IVA (objetivo ${target} %). Mira mermas, stock acumulado y precios de proveedor.`, impact:0 });
  }

  return recs.sort((a, b) => a.priority - b.priority || (b.impact || 0) - (a.impact || 0)).slice(0, 25);
}

// Resumen para la pantalla de Inventario / Compras y para el análisis con IA.
export function backofficeSummary(state, now = Date.now()) {
  const waste = (state.waste || []).filter(w => now - Number(w.at) < 30 * DAY);
  const month = madridDay(now).slice(0, 7);
  const notes = (state.deliveryNotes || []).filter(n => String(n.date).slice(0, 7) === month);
  const bySupplier = {}; for (const n of notes) bySupplier[n.supplier || 'Sin proveedor'] = r2((bySupplier[n.supplier || 'Sin proveedor'] || 0) + Number(n.total || 0));
  return { stockValue: stockValue(state.inventory), wasteCost30: r2(waste.reduce((s, w) => s + Number(w.cost || 0), 0)),
    purchasesMonth: r2(notes.reduce((s, n) => s + Number(n.total || 0), 0)), purchasesBySupplier: bySupplier,
    engineering: menuEngineering(state, 30, now), recommendations: zinaRecommendations(state, now) };
}
