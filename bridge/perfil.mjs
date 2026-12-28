// Perfil del cliente en Kouzina Local
// -----------------------------------
// Los ejecutables que saca la fábrica (fabrica/) llevan dentro un perfil.json con el
// nombre del restaurante, sus mesas, su carta, sus datos fiscales y los módulos que
// tiene. Aquí se decide qué se toma de él y qué manda lo que ya hay en el ordenador:
//
//  - El perfil pone el nombre y los valores de partida.
//  - Lo que el local cambie en la app o en este ordenador gana siempre al perfil.
//  - Sin perfil.json todo funciona como el instalador genérico.
import fs from 'node:fs';
import path from 'node:path';

const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const filled = v => typeof v === 'string' && v.trim() !== '';

export function loadPerfil(here, file = process.env.KOUZINA_PERFIL) {
  if (file) { const p = JSON.parse(fs.readFileSync(file, 'utf8')); if (!p.id || !p.local) throw new Error(`${file} no es un perfil de cliente`); return p; }
  const p = readJson(path.join(here, 'perfil.json'));
  return p?.id && p?.local ? p : null;
}

// Datos fiscales del perfil con los nombres que usa la app. Nunca activa la facturación.
function fiscalOf(perfil) {
  const f = perfil.fiscal || {};
  const out = { tradeName:f.nombreComercial || perfil.nombre, legalName:f.razonSocial, nif:f.nif, address:f.direccion, series:f.serie, defaultVatRate:f.iva, entorno:f.entorno, mode:f.modalidad && (f.modalidad === 'sin-remision' ? 'noverifactu' : 'verifactu') };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

// Con qué arranca un local que aún no tiene datos (src/worker.js · initialState).
export function seedOf(perfil) {
  if (!perfil) return undefined;
  const a = perfil.ajustes || {};
  return {
    ...(perfil.carta ? { menu:perfil.carta } : {}),
    ...(perfil.mesas ? { tables:perfil.mesas } : {}),
    inventory:[], // el queso y el jamón de la demostración no son de nadie
    settings:{ venueName:perfil.nombre, ...(a.pagoInmediato !== undefined ? { instantPaymentAll:a.pagoInmediato } : {}), ...(a.costeObjetivo !== undefined ? { targetFoodCostPct:a.costeObjetivo } : {}) },
    fiscal:fiscalOf(perfil),
  };
}

const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// La carta de muestra se cambia plato a plato: se van los que nadie ha tocado y entra la del
// cliente. Lo que el local haya añadido o cambiado se queda y gana al plato con ese nombre.
// Marcarlo como agotado no cuenta como tocarlo; ponerle foto, receta o alérgenos, sí.
function swapSampleMenu(state, perfil, demoMenu) {
  const face = ({ id, available, instantPayment, ...rest }) => JSON.stringify([id, ...Object.entries(rest).filter(([k, v]) => v !== '' && v != null && (k === 'allergens' || !Array.isArray(v) || v.length)).sort(([a], [z]) => (a < z ? -1 : 1))]);
  const samples = [...demoMenu, ...perfil.cartaMuestra], linked = new Set([...(state.recipes || []), ...(state.inventory || [])].map(x => x.menuItemId).filter(Boolean));
  const known = new Set(samples.flatMap(c => c.items.map(face)));
  for (const item of perfil.carta.flatMap(c => c.items)) known.delete(face(item)); // un plato igual en las dos es del cliente
  const isSample = item => !linked.has(item.id) && known.has(face(item));
  if (!state.menu?.some(c => c.items?.some(isSample))) return false;
  const sampleNames = new Set(samples.map(c => plain(c.name)));
  let kept = state.menu.map(c => ({ ...c, items:(c.items || []).filter(i => !isSample(i)) })).filter(c => c.items.length || !sampleNames.has(plain(c.name)));
  const mine = kept.flatMap(c => c.items), names = new Set(mine.map(i => plain(i.name)));
  const taken = { items:new Set(mine.map(i => i.id)), cats:new Set(kept.map(c => c.id)) };
  const free = (id, used) => { let out = id; for (let n = 2; used.has(out); n++) out = `${id}-${n}`; used.add(out); return out; };
  const fresh = perfil.carta.map(c => {
    const items = c.items.filter(i => !names.has(plain(i.name))).map(i => ({ ...structuredClone(i), id:free(i.id, taken.items) })), own = kept.find(x => plain(x.name) === plain(c.name));
    if (!own) return { ...c, id:free(c.id, taken.cats), items };
    kept = kept.filter(x => x !== own);
    return { ...own, items:[...items, ...own.items] };
  }).filter(c => c.items.length);
  state.menu = [...fresh, ...kept];
  return true;
}

// En un local que ya funciona solo se pone el nombre, se rellena lo que esté vacío y se
// cambia lo que siga siendo de la demostración (El Rincón) o de muestra por lo del cliente.
//   isDemo(clave, valor) → si la carta, las mesas o el inventario siguen sin tocar (src/demo.js)
export function fillState(state, perfil, isDemo, demoMenu = []) {
  if (!perfil) return false;
  const before = JSON.stringify([state.settings, state.fiscal]), seed = seedOf(perfil);
  const demo = ['menu', 'tables', 'inventory'].filter(key => seed[key] && isDemo(key, state[key]) && !(key === 'tables' && state.orders?.length)); // con cuentas abiertas, las mesas esperan
  for (const key of demo) state[key] = structuredClone(seed[key]);
  const swapped = Boolean(perfil.carta && perfil.cartaMuestra) && swapSampleMenu(state, perfil, demoMenu);
  state.settings = { ...state.settings, venueName:perfil.nombre };
  const given = fiscalOf(perfil), f = { ...state.fiscal };
  for (const key of ['tradeName', 'legalName', 'nif', 'address']) if (!filled(f[key]) && filled(given[key])) f[key] = given[key];
  // La serie y la modalidad, solo mientras no haya ninguna factura.
  if (!state.vfLast && !state.invoices?.length && !f.enabled) {
    if (given.series && (!f.series || f.series === 'T')) f.series = given.series;
    if (given.mode && !f.mode) f.mode = given.mode;
  }
  state.fiscal = f;
  return demo.length > 0 || swapped || JSON.stringify([state.settings, state.fiscal]) !== before;
}

// Logo y pies del tique del cliente mientras nadie ponga otros en Hardware e impresoras.
const TICKET = { logo:'logo', footerSale:'pieCobro', footerAccount:'pieCuenta' };
export function withTicketDefaults(stations, perfil) {
  if (!perfil?.tique) return stations;
  const list = stations.some(s => s?.id === 'cash') ? stations : [...stations, { id:'cash' }];
  return list.map(s => (s?.id !== 'cash' ? s : { ...Object.fromEntries(Object.entries(TICKET).filter(([, from]) => perfil.tique[from] !== undefined).map(([to, from]) => [to, perfil.tique[from]])), ...s }));
}
// Al guardar no se copia lo que viene del perfil: así un ejecutable nuevo puede cambiarlo.
export function withoutTicketDefaults(stations, perfil) {
  if (!perfil?.tique) return stations;
  return stations.map(s => (s?.id !== 'cash' ? s : Object.fromEntries(Object.entries(s).filter(([key, value]) => !(TICKET[key] && perfil.tique[TICKET[key]] !== undefined && JSON.stringify(value) === JSON.stringify(perfil.tique[TICKET[key]]))))));
}
// El logo y los pies guardados eran del restaurante anterior; las impresoras se quedan.
export function forgetTicketBrand(root) {
  const file = path.join(root, 'hardware.json'), list = readJson(file);
  if (Array.isArray(list)) fs.writeFileSync(file, JSON.stringify(list.map(s => Object.fromEntries(Object.entries(s || {}).filter(([key]) => !TICKET[key]))), null, 2));
}

// ¿Esos datos son de este mismo restaurante? Por NIF o, si falta, por el nombre.
export function sameRestaurant(state, perfil) {
  const f = state?.fiscal || {}, p = perfil.fiscal || {};
  if (filled(f.nif) && filled(p.nif)) return f.nif === p.nif;
  const known = [perfil.nombre, p.nombreComercial, p.razonSocial].map(plain).filter(n => n.length > 2);
  return [f.tradeName, f.legalName].map(plain).some(n => n && known.some(k => ` ${n} `.includes(` ${k} `)));
}
export const hasActivity = state => Boolean(state && (state.vfLast || state.orders?.length || state.paid?.length || state.invoices?.length || state.caja?.n > 1 || state.caja?.movs?.length));

const shopState = (root, shop) => readJson(path.join(root, shop, 'state.json'));

// Qué local abre este ordenador y con qué conexión.
//   saved: archivo de configuración (~/.kouzina-print-bridge.json) · root: carpeta de datos (~/.kouzina-local)
// Si el ordenador estrena cliente devuelve `save` (lo que hay que guardar) y `changed`:
//   { previous, same, importFrom } → de qué local venía, si es el mismo restaurante y qué datos traer.
export function resolveConfig(saved, perfil, root) {
  let local = { ...(saved.local || {}) }, save = null, changed = null;
  if (!perfil) return { config:{ shop:'el-rincon', port:9101, ...saved, ...local }, save, changed };
  if (local.cliente !== perfil.id) {
    // Tenía el instalador genérico o el ejecutable de otro cliente: lo suyo se aparta, no se mezcla.
    const clientes = { ...saved.clientes, ...(saved.local ? { [local.cliente || 'generico']:local } : {}) };
    const known = clientes[perfil.id];
    const previous = local.shop || 'el-rincon', state = shopState(root, previous);
    const same = previous === perfil.local || Boolean(state && sameRestaurant(state, perfil));
    const next = known ? { ...known } : same || !local.cliente ? { ...local } : {};
    if (!known && !same) delete next.aeat; // el certificado firma en nombre de una empresa concreta
    if (!known && !same && state) next.anterior = previous;
    changed = { previous, same, importFrom:!known && same && previous !== perfil.local && state && !hasActivity(shopState(root, perfil.local)) ? previous : '' };
    local = { ...next, cliente:perfil.id, shop:known?.shop || perfil.local };
    save = { ...saved, clientes, local };
  }
  const extras = perfil.modulos?.reservas?.opciones;
  const { local:_local, clientes:_clientes, ...rest } = saved;
  return { save, changed, config:{
    port:9101, ...(extras ? { reservas:extras } : {}), ...rest, ...local,
    cloudUrl:local.cloudUrl || perfil.nube?.url || '',
    hubSecret:local.hubSecret || perfil.nube?.clave || '',
    producer:{ nif:local.producer?.nif || perfil.fabricante?.nif || '', name:local.producer?.name || perfil.fabricante?.nombre || '' },
  } };
}

// Trae los datos que este ordenador guardaba con otro identificador (carta, mesas,
// cobros, facturas y su cadena de huellas). Los originales no se tocan.
export function importShop(root, from, to) {
  const source = path.join(root, from), target = path.join(root, to);
  fs.mkdirSync(target, { recursive:true });
  for (const name of fs.readdirSync(source)) {
    if (!name.endsWith('.json') || ['__adopted.json', '__alta.json', '__nube.json'].includes(name)) continue; // el alta en la nube es por local
    fs.copyFileSync(path.join(source, name), path.join(target, name));
  }
}

// Resumen de los datos que quedaron con el identificador anterior, para ofrecerlos en la
// app. La demostración sin estrenar no se ofrece: no es de nadie.
export function previousShop(root, shop, isDemo) {
  const state = shop && shopState(root, shop);
  if (!state || (!hasActivity(state) && !filled(state.fiscal?.nif) && isDemo('menu', state.menu) && isDemo('tables', state.tables))) return null;
  return { shop, productos:(state.menu || []).reduce((n, c) => n + (c.items?.length || 0), 0), mesas:(state.tables || []).length, cobros:state.libro?.cobros ?? (state.paid || []).length, facturas:(state.invoices || []).length };
}
