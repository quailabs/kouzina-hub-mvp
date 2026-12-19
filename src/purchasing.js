// Compras y márgenes (inspirado en lo que hace haddock, sobre los datos que ya tiene Kouzina Hub):
// margen por plato a partir de recetas + coste del inventario, alertas de subida de precio,
// proveedores, pedidos y recepción con albarán.

export const PRICE_ALERT_MIN_PCT = 3;
export const DEFAULT_TARGET_FOOD_COST = 30;
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const num = (v, min = 0, max = 1e9) => Math.max(min, Math.min(max, Number(v) || 0));

// Mismo criterio que recipeCost() de public/app.js.
export function lineCost(line, inventory) {
  const item = inventory.find(i => i.id === line.inventoryId);
  if (!item) return null;
  const base = String(item.costUnit || item.unit || 'g').toLowerCase();
  const unit = String(line.unit || base).toLowerCase();
  let factor = 1;
  if (['kg','kilogramo','kilogramos'].includes(base) && ['g','gramo','gramos'].includes(unit)) factor = 0.001;
  else if (['l','lt','litro','litros'].includes(base) && ['ml','mililitro','mililitros'].includes(unit)) factor = 0.001;
  else if (base !== unit) return null;
  return Number(line.quantity || 0) * factor * Number(item.unitCost ?? item.costPerUnit ?? 0);
}

export function dishMargins(state) {
  const inventory = state.inventory || [], recipes = state.recipes || [];
  const target = Number(state.settings?.targetFoodCostPct ?? DEFAULT_TARGET_FOOD_COST);
  const rows = [];
  for (const cat of state.menu || []) for (const item of cat.items || []) {
    const recipe = recipes.find(r => r.menuItemId === item.id);
    const price = Number(item.price) || 0;
    if (!recipe) { rows.push({ id:item.id, name:item.name, category:cat.name, price, status:'sin-receta' }); continue; }
    const servings = Math.max(1, Number(recipe.servings) || 1);
    let total = 0, missing = [];
    for (const line of recipe.ingredients || []) {
      const c = lineCost(line, inventory);
      const inv = inventory.find(i => i.id === line.inventoryId);
      if (c === null || !(Number(inv?.unitCost ?? inv?.costPerUnit) > 0)) missing.push(inv?.name || line.inventoryId);
      else total += c;
    }
    const cost = total / servings;
    // El PVP lleva IVA (10 % en hostelería); el margen se calcula sobre la base.
    const vat = Number(item.vatRate ?? state.fiscal?.defaultVatRate ?? 10);
    const net = price / (1 + vat / 100);
    const foodCostPct = net > 0 ? cost / net * 100 : null;
    rows.push({ id:item.id, name:item.name, category:cat.name, price, net:round2(net), cost:round2(cost), margin:round2(net - cost),
      foodCostPct: foodCostPct === null ? null : Math.round(foodCostPct * 10) / 10, missing,
      status: missing.length ? 'faltan-costes' : foodCostPct > target ? 'alto' : 'ok',
      ingredients:(recipe.ingredients || []).map(l => l.inventoryId) });
  }
  return { target, rows };
}

// Compara el inventario anterior con el nuevo y devuelve alertas de subida de coste.
export function priceChanges(before, after, now = Date.now(), source = 'inventario') {
  const alerts = [];
  for (const item of after || []) {
    const prev = (before || []).find(i => i.id === item.id);
    const oldCost = Number(prev?.costPerUnit) || 0, newCost = Number(item.costPerUnit) || 0;
    if (oldCost > 0 && newCost > 0 && newCost !== oldCost) {
      const pct = (newCost - oldCost) / oldCost * 100;
      if (pct >= PRICE_ALERT_MIN_PCT) alerts.push({ id:`pa-${item.id}-${now}`, inventoryId:item.id, name:item.name, unit:item.costUnit || item.unit || '',
        oldCost, newCost, pct:Math.round(pct * 10) / 10, supplier:item.supplier || '', source, at:now });
    }
  }
  return alerts;
}
export function dishesUsing(state, inventoryId) {
  const ids = (state.recipes || []).filter(r => (r.ingredients || []).some(l => l.inventoryId === inventoryId)).map(r => r.menuItemId);
  return (state.menu || []).flatMap(c => c.items || []).filter(i => ids.includes(i.id)).map(i => i.name);
}

// Productos por debajo del mínimo o sin cobertura hasta la próxima entrega, agrupados por proveedor.
export function reorderSuggestions(state) {
  const groups = {};
  for (const item of state.inventory || []) {
    const qty = Number(item.quantity) || 0, daily = (Number(item.avgWeeklyUse) || 0) / 7;
    const lead = Number(item.deliveryDays ?? 7), buffer = Number(item.alertDays ?? 2), min = Number(item.minStock) || 0;
    const byCoverage = daily > 0 ? Math.ceil(daily * (lead + buffer) - qty) : 0;
    const byMin = min > 0 && qty <= min ? Math.ceil(min * 2 - qty) : 0;
    const suggested = Math.max(byCoverage, byMin);
    if (suggested <= 0) continue;
    const supplier = item.supplier || 'Sin proveedor';
    (groups[supplier] ||= []).push({ inventoryId:item.id, name:item.name, qty:suggested, unit:item.unit || 'unidades', unitPrice:Number(item.costPerUnit) || 0, stock:qty });
  }
  return Object.entries(groups).map(([supplier, lines]) => ({ supplier, lines }));
}

export function sanitizeSupplier(s) {
  const name = str(s?.name, 120); if (!name) return null;
  return { id: str(s.id, 60) || `sup-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`, name,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str(s.email, 160)) ? str(s.email, 160) : '',
    phone: str(s.phone, 20).replace(/[^\d+]/g, ''), contact: str(s.contact, 120), notes: str(s.notes, 500) };
}
export function sanitizeLines(lines) {
  return (Array.isArray(lines) ? lines : []).slice(0, 100).map(l => ({ inventoryId:str(l.inventoryId, 80), name:str(l.name, 120),
    qty:round2(num(l.qty, 0, 100000)), unit:str(l.unit, 30) || 'unidades', unitPrice:Math.round(num(l.unitPrice, 0, 100000) * 10000) / 10000 })).filter(l => l.name && l.qty > 0);
}
export function orderTotal(lines) { return round2((lines || []).reduce((s, l) => s + Number(l.qty) * Number(l.unitPrice || 0), 0)); }

// Texto del pedido para WhatsApp o email.
export function orderMessage(order, shopName = '') {
  const lines = order.lines.map(l => `• ${l.qty} ${l.unit} de ${l.name}`).join('\n');
  return `Hola${order.supplier ? ' ' + order.supplier : ''}, os hacemos el siguiente pedido${shopName ? ' para ' + shopName : ''}:\n\n${lines}${order.deliveryDate ? `\n\nEntrega: ${order.deliveryDate}` : ''}${order.note ? `\n\n${order.note}` : ''}\n\nGracias.`;
}

// Compara lo pedido con lo que dice el albarán. Empareja por inventoryId o por nombre parecido.
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function similar(a, b) {
  const x = norm(a), y = norm(b); if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.includes(y) || y.includes(x)) return 0.85;
  const wa = new Set(x.split(' ').filter(w => w.length > 2)), wb = new Set(y.split(' ').filter(w => w.length > 2));
  const common = [...wa].filter(w => wb.has(w)).length;
  return common ? common / Math.max(wa.size, wb.size) : 0;
}
export function compareDelivery(order, noteLines, tolerancePct = 1) {
  const used = new Set();
  const rows = order.lines.map(line => {
    let best = -1, score = 0;
    (noteLines || []).forEach((n, i) => { if (used.has(i)) return; const s = n.inventoryId && n.inventoryId === line.inventoryId ? 1 : similar(line.name, n.name); if (s > score) { score = s; best = i; } });
    const match = score >= 0.5 ? noteLines[best] : null;
    if (match) used.add(best);
    const receivedQty = match ? Number(match.quantity ?? match.qty) || 0 : 0;
    const notePrice = match ? Number(match.unitPrice) || 0 : 0;
    const issues = [];
    if (!match) issues.push('No aparece en el albarán');
    else {
      if (Math.abs(receivedQty - line.qty) > line.qty * tolerancePct / 100) issues.push(receivedQty < line.qty ? `Faltan ${round2(line.qty - receivedQty)} ${line.unit}` : `Sobran ${round2(receivedQty - line.qty)} ${line.unit}`);
      if (line.unitPrice > 0 && notePrice > 0 && notePrice > line.unitPrice * (1 + tolerancePct / 100)) issues.push(`Precio ${notePrice} € en vez de ${line.unitPrice} € pactado`);
    }
    return { inventoryId:line.inventoryId, name:line.name, unit:line.unit, orderedQty:line.qty, agreedPrice:line.unitPrice, receivedQty, notePrice, noteName:match?.name || '', issues };
  });
  const extras = (noteLines || []).filter((_, i) => !used.has(i)).map(n => ({ name:n.name, quantity:n.quantity, unitPrice:n.unitPrice, issues:['No estaba en el pedido'] }));
  return { rows, extras, ok: rows.every(r => !r.issues.length) && !extras.length };
}
export function claimMessage(order, comparison) {
  const items = [...comparison.rows.filter(r => r.issues.length).map(r => `• ${r.name}: ${r.issues.join('; ')}`), ...comparison.extras.map(e => `• ${e.name}: no estaba en el pedido`)];
  return `Hola${order.supplier ? ' ' + order.supplier : ''}, en el pedido del ${new Date(order.createdAt).toLocaleDateString('es-ES')}${order.deliveryNoteNumber ? ` (albarán ${order.deliveryNoteNumber})` : ''} hemos encontrado estas diferencias:\n\n${items.join('\n')}\n\n¿Nos enviáis el abono o la reposición, por favor? Gracias.`;
}
