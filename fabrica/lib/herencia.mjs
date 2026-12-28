// Herencia de perfiles: base → tipo de negocio → cliente.
// ------------------------------------------------------
// Cada nivel es un JSON que solo dice lo que cambia respecto al anterior:
//
//   fabrica/base.json                         lo común a todos los clientes
//   fabrica/tipos/<tipo>.json                 un tipo de negocio (puede heredar de otro)
//   fabrica/clientes/<cliente>/cliente.json   un restaurante (o un segundo local de otro cliente)
//   fabrica/privado/<cliente>.json            sus datos fiscales y claves; git no los sube
//
// Los objetos se mezclan clave a clave, las listas se sustituyen enteras y `null`
// borra lo heredado. De cada valor se guarda qué nivel lo puso.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIELD, FIELDS, META, FACTORY_ONLY, tableIds } from './campos.mjs';
import { parseMenu, slug } from './carta.mjs';
import { hubKeyFor } from '../../src/hub-key.js';

export const FACTORY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const FILES = ['marca.icono', 'marca.logoTique', 'carta'];
const get = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const LEGAL = { razonSocial:'la razón social', nif:'el NIF', direccion:'la dirección' };

// Mezcla `source` sobre `target` y anota en `origin` de qué nivel sale cada valor.
export function merge(target, source, ref, origin = {}, trail = '') {
  const forget = key => { for (const k of Object.keys(origin)) if (k === key || k.startsWith(`${key}.`)) delete origin[k]; };
  for (const [name, value] of Object.entries(source)) {
    const key = trail ? `${trail}.${name}` : name;
    if (value === null) { delete target[name]; forget(key); continue; }
    if (isObject(value)) {
      if (!isObject(target[name])) { target[name] = {}; forget(key); }
      merge(target[name], value, ref, origin, key);
    } else { target[name] = structuredClone(value); forget(key); origin[key] = ref; }
  }
  return target;
}

export function openFactory({ dir = FACTORY_DIR, privateDir = process.env.KOUZINA_FABRICA_PRIVADO || path.join(dir, 'privado') } = {}) {
  const at = (...p) => path.join(dir, ...p);
  const shown = file => (path.relative(dir, file).startsWith('..') ? file : `fabrica/${path.relative(dir, file).split(path.sep).join('/')}`);
  const modules = JSON.parse(fs.readFileSync(fs.existsSync(at('modulos.json')) ? at('modulos.json') : path.join(FACTORY_DIR, 'modulos.json'), 'utf8'));
  const list = (folder, test) => { try { return fs.readdirSync(folder).filter(test).sort((a, b) => a.localeCompare(b, 'es')); } catch (_) { return []; } };
  const typeIds = () => list(at('tipos'), f => f.endsWith('.json')).map(f => f.slice(0, -5));
  const clientIds = () => list(at('clientes'), f => fs.existsSync(at('clientes', f, 'cliente.json')));

  const fileOf = { base:() => at('base.json'), tipo:id => at('tipos', `${id}.json`), cliente:id => at('clientes', id, 'cliente.json'), privado:id => path.join(privateDir, `${id}.json`) };
  function readLevel(kind, id = '') {
    const file = fileOf[kind](id);
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`${shown(file)} no se puede leer: ${error.message}`);
      if (kind === 'privado') return null;
      throw new Error(kind === 'tipo' ? `no existe el tipo «${id}» (hay: ${typeIds().join(', ')})` : `no existe ${shown(file)}`);
    }
    if (!isObject(raw)) throw new Error(`${shown(file)} tiene que ser un objeto JSON`);
    const titulo = kind === 'base' ? 'Base común' : raw.titulo || raw.nombre || (id === 'comun' ? 'Datos comunes' : id);
    return { ref:kind === 'base' ? 'base' : `${kind}:${id}`, kind, id, titulo, descripcion:raw.descripcion || '', file, raw };
  }

  // De lo más general a lo más concreto. «hereda» admite un tipo o, en un cliente,
  // «cliente:<id>» para el segundo local de un restaurante que ya existe.
  function levelsOf(kind, id = '', trail = []) {
    const level = readLevel(kind, id);
    if (trail.includes(level.ref)) throw new Error(`la herencia da vueltas: ${[...trail, level.ref].join(' → ')}`);
    if (kind === 'base') return [level, readLevel('privado', 'comun')].filter(Boolean);
    const parent = String(level.raw.hereda || 'base');
    const next = parent === 'base' ? ['base'] : parent.startsWith('cliente:') && kind === 'cliente' ? ['cliente', parent.slice(8)] : ['tipo', parent];
    return [...levelsOf(...next, [...trail, level.ref]), level, ...(kind === 'cliente' ? [readLevel('privado', id)] : [])].filter(Boolean);
  }

  // Un nivel listo para mezclar: módulos abreviados y rutas de archivo resueltas.
  function normalized({ raw, file }) {
    const data = structuredClone(raw);
    for (const key of META) delete data[key];
    if (isObject(data.modulos)) for (const [id, v] of Object.entries(data.modulos)) if (typeof v === 'boolean') data.modulos[id] = { activo:v };
    for (const key of FILES) {
      const value = get(data, key);
      if (typeof value !== 'string') continue;
      // Junto al archivo que la nombra o, si no está ahí, en fabrica/.
      const near = path.resolve(path.dirname(file), value);
      const parts = key.split('.'), leaf = parts.pop();
      (parts.length ? get(data, parts.join('.')) : data)[leaf] = fs.existsSync(near) ? near : at(value);
    }
    return data;
  }

  function checkLevel(level, data, errors, warnings) {
    const where = shown(level.file);
    const visit = (obj, trail) => {
      for (const [name, value] of Object.entries(obj)) {
        const key = trail ? `${trail}.${name}` : name;
        if (/certificad|pfx|p12|passphrase|contrase|password/i.test(name)) { errors.push(`${where}: «${key}» no puede ir en la fábrica. El certificado y las contraseñas se ponen en el ordenador del local.`); continue; }
        if (key.startsWith('modulos.')) { checkModule(key.slice(8), value, where, errors); continue; }
        if (FACTORY_ONLY.includes(key)) { if (level.ref !== 'privado:comun') errors.push(`${where}: «${key}» solo puede ir en ${shown(fileOf.privado('comun'))}`); continue; }
        const field = FIELD[key];
        if (field) {
          if (value === null) continue;
          if (field.privado && level.kind !== 'privado') { errors.push(`${where}: «${key}» no puede ir aquí, porque el repositorio es público. Ponlo en ${shown(fileOf.privado(level.kind === 'cliente' ? level.id : 'comun'))}`); continue; }
          const problem = field.valida?.(value);
          if (problem) errors.push(`${where}: «${key}»: ${problem}`);
          continue;
        }
        if (isObject(value) && [...FIELDS.map(f => f.clave), 'modulos.'].some(k => k.startsWith(`${key}.`))) { visit(value, key); continue; }
        const like = closest(key, FIELDS.map(f => f.clave));
        warnings.push(`${where}: no conozco «${key}» y no hace nada${like ? `. ¿Querías decir «${like}»?` : ''}`);
      }
    };
    visit(data, '');
  }
  function checkModule(id, value, where, errors) {
    const known = modules.find(m => m.id === id);
    if (!known) return errors.push(`${where}: no existe el módulo «${id}» (hay: ${modules.map(m => m.id).join(', ')})`);
    if (value === null) return undefined;
    if (!isObject(value)) return errors.push(`${where}: «modulos.${id}» tiene que ser true, false o { "activo": …, "opciones": … }`);
    if (known.fijo && value.activo === false) errors.push(`${where}: «${known.nombre}» es imprescindible y no se puede quitar`);
    for (const [name, option] of Object.entries(value.opciones || {})) {
      if (option === null) continue;
      if (!(known.opciones || []).some(o => o.id === name)) errors.push(`${where}: el módulo «${id}» no tiene la opción «${name}»`);
      if (isSecretKey(option)) errors.push(`${where}: «modulos.${id}.opciones.${name}» es una clave secreta. En un ejecutable solo puede ir la publicable`);
    }
    return undefined;
  }

  // Perfil completo de un nivel, con el origen de cada valor y los fallos encontrados.
  function resolve(kind, id = '') {
    const levels = levelsOf(kind, id);
    const errors = [], warnings = [], origin = {}, value = {};
    for (const level of levels) {
      const data = normalized(level);
      checkLevel(level, data, errors, warnings);
      if (kind === 'cliente' && level.id && level.id !== id && level.id !== 'comun') { // el segundo local hereda la marca, no la identidad técnica
        delete data.local;
        if (data.nube) delete data.nube.clave;
      }
      merge(value, data, level.ref, origin);
    }
    const type = levels.findLast(l => l.kind === 'tipo');
    if (kind === 'cliente') {
      if (!/^[a-z0-9-]{1,60}$/.test(id)) errors.push(`la carpeta «${id}» solo puede llevar minúsculas, números y guiones`);
      if (!value.nombre) errors.push(`fabrica/clientes/${id}/cliente.json: falta «nombre»`);
      if (!value.local) { value.local = id; origin.local = `cliente:${id}`; }
    }
    let menu = null;
    if (Array.isArray(value.carta)) menu = value.carta;
    else if (value.carta) {
      const file = value.carta;
      try {
        const text = fs.readFileSync(file, 'utf8');
        if (file.endsWith('.json')) menu = JSON.parse(text);
        else { const parsed = parseMenu(text); menu = parsed.menu; for (const e of parsed.errors) errors.push(`${shown(file)}, ${e}`); }
      } catch (error) { errors.push(error.code === 'ENOENT' ? `no encuentro la carta ${shown(file)}` : `${shown(file)}: ${error.message}`); }
    }
    for (const key of ['marca.icono', 'marca.logoTique']) { const file = get(value, key); if (file && !fs.existsSync(file)) errors.push(`no encuentro la imagen ${shown(file)}`); }
    // No impide sacar el ejecutable: el tique sale sin esos datos hasta que se escriban en el local.
    const lacks = kind === 'cliente' ? Object.keys(LEGAL).filter(k => !value.fiscal?.[k]).map(k => LEGAL[k]) : [], many = lacks.length > 1;
    const missing = lacks.length ? `${many ? 'faltan' : 'falta'} ${new Intl.ListFormat('es').format(lacks)} (${many ? 'van' : 'va'} en ${shown(fileOf.privado(id))}). Sin eso, habrá que completarlo en el ordenador del local, en Configuración > Facturación` : '';
    return { kind, id, ref:levels.findLast(l => l.kind !== 'privado').ref, levels, value, origin, menu, type:type?.id || '', typeName:type?.titulo || '', errors:[...new Set(errors)], warnings:[...new Set(warnings)], missing };
  }

  // Choques entre clientes que por separado parecen correctos.
  function conflicts() {
    const problems = [], shops = new Map(), series = new Map();
    for (const id of clientIds()) {
      let r; try { r = resolve('cliente', id); } catch (_) { continue; }
      const { local, fiscal = {} } = r.value;
      if (shops.has(local)) problems.push(`«${id}» y «${shops.get(local)}» tienen el mismo identificador de local (${local}): mezclarían sus datos en la nube`);
      else shops.set(local, id);
      if (!fiscal.nif) continue;
      const key = `${fiscal.nif}·${fiscal.serie || 'T'}`;
      if (series.has(key)) problems.push(`«${id}» y «${series.get(key)}» facturan con el mismo NIF y la misma serie (${fiscal.serie || 'T'}): repetirían números de factura. Pon otra serie en uno de los dos`);
      else series.set(key, id);
    }
    return problems;
  }

  // Lo que viaja dentro del ejecutable (perfil.json). Es una lista cerrada: la clave
  // maestra de la nube y lo que no se reconoce se quedan en la fábrica.
  async function perfil(id) {
    const r = resolve('cliente', id), errors = [...r.errors, ...conflicts().filter(p => p.includes(`«${id}»`))];
    if (errors.length) throw Object.assign(new Error(`El perfil de «${id}» tiene fallos:\n  - ${errors.join('\n  - ')}`), { errors });
    const v = r.value, pick = (obj, ...keys) => Object.fromEntries(keys.filter(k => obj?.[k] !== undefined).map(k => [k, obj[k]]));
    const nube = pick(v.nube, 'url', 'clave');
    // Con carta propia viaja también la de muestra de su tipo: donde siga puesta, se cambia por la buena.
    const sample = r.type && /^(cliente|privado):/.test(r.origin.carta || '') ? resolve('tipo', r.type).menu : null;
    if (nube.url && !nube.clave && v.nube.claveMaestra) nube.clave = await hubKeyFor(v.nube.claveMaestra, v.local);
    return {
      formato:1, id, nombre:v.nombre, nombreCorto:v.nombreCorto || shortName(v.nombre), local:v.local, tipo:r.type,
      marca:pick(v.marca, 'producto', 'lema', 'color'),
      modulos:Object.fromEntries(modules.map(m => { const own = v.modulos?.[m.id] || {}; return [m.id, { activo:own.activo !== false, ...(own.opciones && Object.keys(own.opciones).length ? { opciones:own.opciones } : {}) }]; })),
      fiscal:{ nombreComercial:v.nombre, ...pick(v.fiscal, 'nombreComercial', 'razonSocial', 'nif', 'direccion', 'serie', 'iva', 'modalidad', 'entorno') },
      ...(v.mesas ? { mesas:v.mesas.flatMap(z => tableIds(z).map((mesa, i) => ({ id:mesa, area:z.zona.trim(), sort:i }))) } : {}),
      ...(r.menu ? { carta:r.menu } : {}), ...(r.menu && sample ? { cartaMuestra:sample } : {}),
      ajustes:pick(v.ajustes, 'pagoInmediato', 'costeObjetivo'),
      tique:pick(v.tique, 'pieCobro', 'pieCuenta'),
      nube, fabricante:pick(v.fabricante, 'marca', 'web', 'nif', 'nombre'),
    };
  }

  return { dir, privateDir, modules, shown, typeIds, clientIds, fileOf, readLevel, levelsOf, resolve, conflicts, perfil };
}

export function shortName(name) {
  const words = String(name || '').trim().split(/\s+/);
  let out = words.shift() || '';
  for (const w of words) { if (`${out} ${w}`.length > 14) break; out += ` ${w}`; }
  return out.slice(0, 14);
}
// «Los Portales» → «LosPortales», para los nombres de archivo.
export const fileBase = name => slug(name, 60).split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('') || 'Kouzina';

// Clave de servicio de Supabase (nueva «sb_secret_…» o JWT con role service_role).
export function isSecretKey(value) {
  const v = String(value || '');
  if (/^sb_secret_/.test(v)) return true;
  try { return JSON.parse(Buffer.from(v.split('.')[1] || '', 'base64url').toString()).role === 'service_role'; } catch (_) { return false; }
}

// Clave conocida más parecida (para avisar de erratas).
function closest(key, known) {
  const distance = (a, b) => {
    const row = Array.from({ length:b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) { let prev = row[0]; row[0] = i; for (let j = 1; j <= b.length; j++) { const keep = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = keep; } }
    return row[b.length];
  };
  const best = known.map(k => [distance(key.toLowerCase(), k.toLowerCase()), k]).sort((a, b) => a[0] - b[0])[0];
  return best && best[0] <= Math.max(2, Math.floor(key.length / 4)) ? best[1] : known.find(k => k.endsWith(`.${key}`)) || '';
}
