// Carta en texto llano, para poder pegarla de un correo o un PDF y editarla a mano:
//
//   # ☕ Cafés
//   Café con leche | 1,50 | En taza o en vaso
//   ! Lácteos
//   + Leche de avena | 0,40
//
//   # 🍽️ Comidas
//   Menú del día | 13,50 | Bebida incluida
//   * Primer plato: Sopa del día; Ensalada mixta; Torreznos +1,50
//   * Segundo plato: Cocido; Merluza a la plancha +1,50
//
// «#» abre una categoría (con icono opcional), cada línea es «nombre | precio |
// descripción», «+» añade un extra al producto de arriba y «*» un plato del menú
// (opciones separadas por «;», con su suplemento). «!» dice los alérgenos del producto
// («! ninguno» si no lleva); sin esa línea, la app los da por revisar. «//» es un comentario.
export const slug = (text, max = 60) => String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');

const ICONS = [
  [/desayun|tostad/, '☀️'], [/caf[eé]|infusi/, '☕'], [/cervez|caña/, '🍺'], [/vino|copa|c[oó]ctel|licor/, '🍷'], [/bebida|refresco|zumo|agua/, '🥤'],
  [/postre|dulce|tarta|boller/, '🍰'], [/helado/, '🍨'], [/pizza/, '🍕'], [/hambur/, '🍔'], [/bocad|montad|s[aá]ndwich/, '🥪'], [/pescad|marisc/, '🐟'],
  [/carne|brasa|parrill/, '🥩'], [/ensalad/, '🥗'], [/arroz|paella/, '🥘'], [/tapa|raci[oó]n|entrant|picar/, '🍢'], [/ni[nñ]o|infantil/, '🧒'],
];
const iconFor = name => (ICONS.find(([re]) => re.test(name.toLowerCase())) || [null, '🍽️'])[1];

// Los 14 de declaración obligatoria, con el identificador que guarda la app. Se escribe el primer
// nombre; los demás también se entienden, en singular o en plural.
export const ALLERGENS = {
  gluten:['gluten', 'trigo', 'cereal', 'cereales'], crustaceans:['crustáceos'], eggs:['huevo'], fish:['pescado'], peanuts:['cacahuetes'], soy:['soja'],
  milk:['lácteos', 'leche', 'lactosa'], nuts:['frutos secos', 'frutos de cáscara'], celery:['apio'], mustard:['mostaza'], sesame:['sésamo'],
  sulphites:['sulfitos'], lupin:['altramuces', 'altramuz'], molluscs:['moluscos'],
};
const bare = text => slug(text).replace(/s(?=-|$)/g, '');
const ALLERGEN_OF = new Map(Object.entries(ALLERGENS).flatMap(([id, names]) => names.map(name => [bare(name), id])));

// «1,50», «1.50 €» o «12» → número. Devuelve null si no es un precio.
export function parsePrice(text) {
  const m = /^\s*(\d{1,5})(?:[.,](\d{1,2}))?\s*€?\s*$/.exec(String(text));
  return m ? Number(`${m[1]}.${(m[2] || '0').padEnd(2, '0')}`) : null;
}
const priceText = n => Number(n || 0).toFixed(2).replace('.', ',');

export function parseMenu(text) {
  const menu = [], errors = [];
  const used = new Set();
  const unique = (base, taken) => { let id = base || 'producto'; for (let n = 2; taken.has(id); n++) id = `${base}-${n}`; taken.add(id); return id; };
  let cat = null, item = null;
  String(text).replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim(), fail = msg => errors.push(`línea ${i + 1}: ${msg}`);
    if (!line || line.startsWith('//')) return;
    if (line.startsWith('#')) {
      const title = line.replace(/^#+\s*/, '');
      const m = /^(\p{Extended_Pictographic}[\p{Emoji_Modifier}\u200d\ufe0f\p{Extended_Pictographic}]*)\s*(.*)$/u.exec(title);
      const name = (m ? m[2] : title).trim();
      item = null;
      if (!name) { cat = null; return fail('falta el nombre de la categoría'); }
      cat = { id:unique(slug(name, 30) || 'categoria', new Set(menu.map(c => c.id))), name:name.slice(0, 40), icon:m ? m[1] : iconFor(name), items:[] };
      menu.push(cat);
      return;
    }
    if (line.startsWith('+')) {
      if (!item) return fail('hay un extra («+») sin un producto encima');
      const [name, price = '0'] = line.slice(1).split('|').map(s => s.trim());
      const value = parsePrice(price);
      if (!name) return fail('falta el nombre del extra');
      if (value == null) return fail(`«${price}» no es un precio`);
      item.modifiers.push({ id:unique(slug(name, 40) || 'extra', new Set(item.modifiers.map(x => x.id))), name:name.slice(0, 80), price:value });
      return;
    }
    if (line.startsWith('!')) {
      if (!item) return fail('hay unos alérgenos («!») sin un producto encima');
      const names = line.slice(1).split(/[,;]|\sy\s/).map(s => s.trim()).filter(Boolean);
      if (!names.length) return fail('escribe los alérgenos así: «! Gluten, lácteos», o «! ninguno»');
      if (names.length === 1 && bare(names[0]) === 'ninguno') { item.allergens = []; return; }
      const odd = names.find(name => !ALLERGEN_OF.has(bare(name)));
      if (odd) return fail(`no conozco el alérgeno «${odd}» (hay: ${Object.values(ALLERGENS).map(([name]) => name).join(', ')})`);
      item.allergens = Object.keys(ALLERGENS).filter(id => names.some(name => ALLERGEN_OF.get(bare(name)) === id));
      return;
    }
    if (line.startsWith('*')) {
      if (!item) return fail('hay un plato del menú («*») sin un producto encima');
      const at = line.indexOf(':');
      const name = (at < 0 ? line.slice(1) : line.slice(1, at)).trim();
      const options = (at < 0 ? '' : line.slice(at + 1)).split(';').map(s => s.trim()).filter(Boolean);
      if (!name || !options.length) return fail('escribe el plato así: «* Primer plato: Sopa; Ensalada +1,50»');
      const optionIds = new Set();
      item.kind = 'package';
      (item.courses ||= []).push({ id:unique(slug(name, 40) || 'plato', new Set(item.courses?.map(c => c.id) || [])), name:name.slice(0, 80), required:true, options:options.map(option => {
        const m = /^(.*?)\s*\+\s*(\d[\d.,]*)\s*€?$/.exec(option);
        const label = (m ? m[1] : option).trim();
        return { id:unique(slug(label, 40) || 'opcion', optionIds), name:label.slice(0, 120), supplement:m ? parsePrice(m[2]) ?? 0 : 0, available:true };
      }) });
      return;
    }
    const [name, price, ...rest] = line.split('|').map(s => s.trim());
    if (!cat) return fail(`«${name}» está fuera de una categoría: pon antes una línea «# Categoría»`);
    if (price === undefined) return fail(`falta el precio de «${name}» (escribe «${name} | 9,50»)`);
    const value = parsePrice(price);
    if (!name) return fail('falta el nombre del producto');
    if (value == null) return fail(`«${price}» no es un precio (producto «${name}»)`);
    item = { id:unique(slug(name) || 'producto', used), name:name.slice(0, 80), description:rest.join(' | ').slice(0, 300), price:value, modifiers:[] };
    cat.items.push(item);
  });
  const total = menu.reduce((sum, c) => sum + c.items.length, 0);
  if (menu.length > 40) errors.push(`hay ${menu.length} categorías y el máximo es 40`);
  if (total > 500) errors.push(`hay ${total} productos y el máximo es 500`);
  return { menu, errors, total };
}

// Camino inverso: la carta de la app (o la heredada) en texto, para editarla.
export function menuToText(menu) {
  return (menu || []).map(cat => [`# ${cat.icon ? `${cat.icon} ` : ''}${cat.name}`, ...(cat.items || []).flatMap(item => [
    [item.name, priceText(item.price), item.description].filter((v, i) => i < 2 || v).join(' | '),
    ...(Array.isArray(item.allergens) ? [`! ${item.allergens.map(id => ALLERGENS[id]?.[0]).filter(Boolean).join(', ') || 'ninguno'}`] : []),
    ...(item.courses || []).map(c => `* ${c.name}: ${(c.options || []).map(o => `${o.name}${o.supplement ? ` +${priceText(o.supplement)}` : ''}`).join('; ')}`),
    ...(item.modifiers || []).map(m => `+ ${m.name} | ${priceText(m.price)}`),
  ])].join('\n')).join('\n\n') + '\n';
}
