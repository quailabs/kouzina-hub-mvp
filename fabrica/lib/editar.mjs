// Cambia los archivos de la fábrica: lo usan el panel y la línea de comandos. Cada valor
// va a su sitio: los datos fiscales y las claves, a fabrica/privado/.
import fs from 'node:fs';
import path from 'node:path';
import { FIELD } from './campos.mjs';
import { parseMenu, slug } from './carta.mjs';
import { decodePng, encodePng, square } from './imagen.mjs';

// JSON legible: lo que cabe en una línea se queda en una línea.
export function pretty(value, indent = '') {
  const flat = JSON.stringify(value, null, 1)?.replace(/\n\s*/g, ' ').replace(/\[ | \]/g, m => m.trim());
  if (value === null || typeof value !== 'object' || (indent && flat.length + indent.length < 96)) return flat;
  const inner = `${indent}  `, list = Array.isArray(value) ? value.map(v => inner + pretty(v, inner)) : Object.entries(value).map(([k, v]) => `${inner}${JSON.stringify(k)}: ${pretty(v, inner)}`);
  const [open, close] = Array.isArray(value) ? '[]' : '{}';
  return list.length ? `${open}\n${list.join(',\n')}\n${indent}${close}` : open + close;
}
function put(obj, keys, value) {
  const [first, ...rest] = keys;
  if (!rest.length) { if (value === undefined) delete obj[first]; else obj[first] = value; return obj; }
  const child = obj[first] && typeof obj[first] === 'object' && !Array.isArray(obj[first]) ? obj[first] : {};
  put(child, rest, value);
  if (Object.keys(child).length) obj[first] = child; else delete obj[first];
  return obj;
}

export function openEditor(factory) {
  const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive:true }); fs.writeFileSync(`${file}.nuevo`, `${pretty(value)}\n`); fs.renameSync(`${file}.nuevo`, file); };
  const privateOf = (kind, id) => { if (kind === 'tipo') throw new Error('Este dato es de un solo cliente o de todos: ponlo en el cliente o en la base.'); return factory.fileOf.privado(kind === 'cliente' ? id : 'comun'); };
  const known = (kind, id) => { if (!['base', 'tipo', 'cliente'].includes(kind) || (kind !== 'base' && !(kind === 'tipo' ? factory.typeIds() : factory.clientIds()).includes(id))) throw new Error('no existe'); };
  const folderOf = (kind, id) => (kind === 'cliente' ? path.dirname(factory.fileOf.cliente(id)) : factory.dir);

  // value undefined → se quita de este nivel y vuelve a mandar lo heredado.
  function set(kind, id, key, value) {
    known(kind, id);
    const field = FIELD[key], meta = ['titulo', 'descripcion', 'hereda'].includes(key), module = key.match(/^modulos\.([a-z-]+)\.(activo|opciones\.\w+)$/);
    if (!field && !meta && !module) throw new Error(`no existe el dato «${key}»`);
    if (field && value !== undefined) { const problem = field.valida?.(value); if (problem) throw new Error(`${field.nombre}: ${problem}`); }
    if (field?.propio && kind !== 'cliente') throw new Error(`«${field.nombre}» es de cada cliente`);
    if (field?.soloFabrica && kind !== 'base') throw new Error(`«${field.nombre}» es común: ponlo en la base`);
    const file = field?.privado ? privateOf(kind, id) : factory.fileOf[kind](id);
    const before = read(file), next = structuredClone(before || {});
    // «modulos.ia: false» abreviado pasa a objeto para poder tocar sus opciones.
    if (module && typeof next.modulos?.[module[1]] === 'boolean') next.modulos[module[1]] = { activo:next.modulos[module[1]] };
    put(next, key.split('.'), value);
    write(file, next);
    // Un cambio que deja el nivel en mal estado no se guarda.
    try {
      const problem = value !== undefined && factory.resolve(kind, id).errors.find(e => e.includes(key));
      if (problem) throw new Error(problem);
    } catch (error) { if (before) write(file, before); else fs.rmSync(file, { force:true }); throw error; }
  }

  function create(kind, { nombre, hereda, id = slug(nombre || '', 40) }) {
    nombre = String(nombre || '').trim();
    if (!nombre) throw new Error('Escribe el nombre');
    if (!/^[a-z0-9-]{1,60}$/.test(id)) throw new Error('El identificador solo lleva minúsculas, números y guiones');
    if ((kind === 'tipo' ? factory.typeIds() : factory.clientIds()).includes(id)) throw new Error(`Ya existe «${id}»`);
    if (kind === 'tipo' && ['base', 'comun'].includes(id)) throw new Error('Ese nombre está reservado');
    const parent = hereda || 'base';
    factory.levelsOf(...(parent === 'base' ? ['base'] : parent.startsWith('cliente:') ? ['cliente', parent.slice(8)] : ['tipo', parent]));
    if (kind === 'tipo' && parent.startsWith('cliente:')) throw new Error('Un tipo solo puede heredar de la base o de otro tipo');
    const problem = kind === 'cliente' && FIELD.nombre.valida(nombre);
    if (problem) throw new Error(`Nombre: ${problem}`);
    write(factory.fileOf[kind](id), { hereda:parent, ...(kind === 'tipo' ? { titulo:nombre } : { nombre }) });
    return id;
  }

  // El icono se guarda cuadrado y de 1024 puntos como mucho; el logo del tique, tal cual.
  function image(kind, id, key, png) {
    known(kind, id);
    const img = decodePng(png), size = Math.min(1024, Math.max(img.width, img.height));
    const name = { 'marca.icono':'icono', 'marca.logoTique':'logo-tique' }[key];
    if (!name) throw new Error('esa imagen no existe');
    const rel = kind === 'cliente' ? `marca/${name}.png` : `marca/${kind === 'base' ? '' : `${id}-`}${name}.png`;
    const file = path.join(folderOf(kind, id), rel);
    fs.mkdirSync(path.dirname(file), { recursive:true });
    fs.writeFileSync(file, key === 'marca.icono' ? encodePng(square(img, size)) : png);
    set(kind, id, key, rel);
  }

  function menu(kind, id, text) {
    known(kind, id);
    const { errors, total } = parseMenu(text);
    if (errors.length) throw new Error(errors.slice(0, 5).join('\n'));
    if (!total) throw new Error('La carta no tiene ningún producto');
    const rel = kind === 'cliente' ? 'carta.txt' : `cartas/${kind === 'base' ? 'base' : id}.txt`;
    fs.mkdirSync(path.dirname(path.join(folderOf(kind, id), rel)), { recursive:true });
    fs.writeFileSync(path.join(folderOf(kind, id), rel), `${text.replace(/\r\n?/g, '\n').trim()}\n`);
    set(kind, id, 'carta', rel);
    return total;
  }

  return { set, create, image, menu };
}
