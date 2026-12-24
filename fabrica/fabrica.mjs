#!/usr/bin/env node
// Fábrica de ejecutables de Kouzina Local. Guía: fabrica/README.md
import { openFactory } from './lib/herencia.mjs';
import { openEditor } from './lib/editar.mjs';
import { MACHINES, thisMachine } from './lib/maquinas.mjs';
import { FIELDS } from './lib/campos.mjs';

if (Number(process.versions.node.split('.')[0]) < 20) { console.error(`La fábrica necesita Node.js 20 o posterior y aquí está el ${process.versions.node}. Descárgalo en https://nodejs.org`); process.exit(1); }

const HELP = `Fábrica de ejecutables de Kouzina Local

  node fabrica                                   abre el panel en el navegador
  node fabrica listar                            clientes y tipos de negocio
  node fabrica ver <cliente>                     su perfil y de qué nivel sale cada dato
  node fabrica nuevo "<nombre>" [--tipo bar]     da de alta un cliente
  node fabrica validar                           revisa todos los clientes
  node fabrica construir <cliente|todos|generico> [--maquina windows,mac-apple] [--suelto]
  node fabrica probar <cliente>                  abre su app aquí, sin instalar nada

Máquinas: ${Object.keys(MACHINES).join(', ')}, esta o todas. Sin --maquina, las del cliente.
--suelto deja también el programa sin comprimir.`;

const argv = process.argv.slice(2), options = {}, words = [];
for (let i = 0; i < argv.length; i++) {
  const m = argv[i].match(/^--([a-z]+)(?:=(.*))?$/);
  if (!m) words.push(argv[i]);
  else if (m[1] === 'suelto' || m[1] === 'ayuda') options[m[1]] = true;
  else options[m[1]] = m[2] ?? argv[++i];
}
const factory = openFactory();
const show = v => (typeof v === 'string' ? v.replace(/\n/g, ' / ') : JSON.stringify(v));
const get = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

const commands = {
  async panel() { await (await import('./lib/panel.mjs')).startPanel(factory, { port:Number(options.puerto) || undefined }); },
  listar() {
    console.log('Tipos de negocio');
    for (const id of factory.typeIds()) { const { levels } = factory.resolve('tipo', id); console.log(`  ${id.padEnd(18)} ${levels.map(l => l.titulo).join(' → ')}`); }
    console.log('\nClientes');
    for (const id of factory.clientIds()) { const r = factory.resolve('cliente', id); console.log(`  ${id.padEnd(18)} ${r.levels.filter(l => l.kind !== 'privado').map(l => l.titulo).join(' → ')}${r.errors.length ? `   ✗ ${r.errors.length} fallos` : ''}`); }
  },
  ver(id) {
    const r = factory.resolve('cliente', client(id)), title = Object.fromEntries(r.levels.map(l => [l.ref, l.kind === 'privado' ? 'privado' : l.titulo]));
    for (const f of FIELDS) { const v = get(r.value, f.clave); if (v !== undefined) console.log(`${f.clave.padEnd(24)} ${show(f.clave === 'nube.clave' ? '••••••' : f.tipo === 'imagen' || f.tipo === 'carta' ? factory.shown(v) : v).slice(0, 70).padEnd(72)} ${title[r.origin[f.clave]] || ''}`); }
    const off = factory.modules.filter(m => r.value.modulos?.[m.id]?.activo === false).map(m => m.nombre);
    console.log(`\nMódulos apagados: ${off.join(', ') || 'ninguno'}`);
    report(r);
  },
  nuevo(name) {
    const id = openEditor(factory).create('cliente', { nombre:name, hereda:options.tipo || 'restaurante', id:options.id });
    console.log(`Creado ${factory.shown(factory.fileOf.cliente(id))}\nSiguiente paso: node fabrica construir ${id}`);
  },
  validar() {
    let bad = 0;
    for (const id of factory.typeIds()) { const r = factory.resolve('tipo', id); bad += report(r, `Tipo ${id}`); }
    for (const id of factory.clientIds()) { const r = factory.resolve('cliente', id); bad += report(r, `Cliente ${id}`); }
    for (const problem of factory.conflicts()) { bad++; console.log(`✗ ${problem}`); }
    if (bad) process.exitCode = 1; else console.log('Sin errores.');
  },
  async construir(id) {
    const { build } = await import('./lib/construir.mjs');
    if (!id) throw new Error('Di qué cliente: node fabrica construir los-portales');
    const machines = options.maquina === 'todas' ? Object.keys(MACHINES) : options.maquina?.split(',').map(m => (m === 'esta' ? thisMachine() : m));
    for (const one of id === 'todos' ? factory.clientIds() : [id === 'generico' ? '' : client(id)]) await build(factory, one, { machines, suelto:options.suelto });
  },
  async probar(id) {
    const { preview } = await import('./lib/probar.mjs');
    const { url } = await preview(factory, client(id));
    console.log(`Prueba de ${id} en ${url} (con datos de mentira que se borran al salir). Ctrl+C para terminar.`);
  },
};
function client(id) { if (!factory.clientIds().includes(id)) throw new Error(`No existe el cliente «${id || ''}». Hay: ${factory.clientIds().join(', ')}`); return id; }
function report({ errors, warnings, missing }, title) {
  for (const e of errors) console.log(`✗ ${title ? `${title}: ` : ''}${e}`);
  for (const w of [...warnings, missing].filter(Boolean)) console.log(`! ${title ? `${title}: ` : ''}${w}`);
  return errors.length;
}

const [command = 'panel', ...rest] = words;
if (options.ayuda || !commands[command]) { console.log(HELP); process.exitCode = options.ayuda || command === 'ayuda' ? 0 : 1; }
else Promise.resolve().then(() => commands[command](...rest)).catch(error => { console.error(`\n${error.message}\n`); process.exit(1); });
