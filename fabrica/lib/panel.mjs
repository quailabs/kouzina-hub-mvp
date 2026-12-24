// Panel de la fábrica: una página que solo se abre en este ordenador (127.0.0.1).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fork, spawn } from 'node:child_process';
import { FACTORY_DIR, shortName } from './herencia.mjs';
import { openEditor } from './editar.mjs';
import { GROUPS, FIELDS, tableIds } from './campos.mjs';
import { MACHINES, thisMachine } from './maquinas.mjs';
import { menuToText } from './carta.mjs';
import { encodePng, readPng, ticketLogo } from './imagen.mjs';
import { DIST } from './construir.mjs';
import { preview } from './probar.mjs';

const get = (obj, key) => key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
// «cliente», «los-portales»… y nada que pueda salirse de la carpeta de la fábrica.
const checkLevel = (kind, id) => { if (!['base', 'tipo', 'cliente'].includes(kind) || !/^[a-z0-9-]*$/.test(id) || (kind === 'base') !== (id === '')) throw Object.assign(new Error('no existe'), { status:404 }); };
const STATIC = { '/':['panel/index.html', 'text/html'], '/panel.js':['panel/panel.js', 'text/javascript'], '/panel.css':['panel/panel.css', 'text/css'], '/paleta.mjs':['lib/paleta.mjs', 'text/javascript'], '/carta.mjs':['lib/carta.mjs', 'text/javascript'] };

export async function startPanel(factory, { port = 9200, open = true } = {}) {
  const editor = openEditor(factory), jobs = [];
  let queue = Promise.resolve();

  const history = () => { try { return fs.readFileSync(path.join(DIST, 'registro.jsonl'), 'utf8').trim().split('\n').slice(-200).map(l => JSON.parse(l)); } catch (_) { return []; } };
  const summary = kind => id => {
    try {
      const r = factory.resolve(kind, id), level = r.levels.findLast(l => l.kind === kind);
      return { id, titulo:level.titulo, descripcion:level.descripcion, hereda:level.raw.hereda || 'base', tipo:r.typeName, color:r.value.marca?.color, fallos:r.errors.length };
    } catch (error) { return { id, titulo:id, descripcion:'', hereda:'', tipo:'', fallos:1, error:error.message }; }
  };
  function overview() {
    return { tipos:factory.typeIds().map(summary('tipo')), clientes:factory.clientIds().map(summary('cliente')), grupos:GROUPS, campos:FIELDS.map(({ valida, ...f }) => f), modulos:factory.modules, maquinas:Object.entries(MACHINES).map(([id, m]) => ({ id, nombre:m.nombre, detalle:m.detalle })), esta:thisMachine(), choques:factory.conflicts(), privado:factory.privateDir, trabajo:jobs.find(j => ['en cola', 'en marcha'].includes(j.estado)) || null };
  }
  function detail(kind, id) {
    const r = factory.resolve(kind, id), level = r.levels.findLast(l => l.kind === kind), own = [level.ref, kind === 'base' ? 'privado:comun' : `privado:${id}`];
    const value = {}, origin = {};
    for (const f of FIELDS) {
      const v = get(r.value, f.clave);
      if (v === undefined) continue;
      // Las claves no se enseñan: solo si están puestas.
      value[f.clave] = f.tipo === 'clave' || f.tipo === 'imagen' ? true : f.tipo === 'carta' ? factory.shown(String(v)) : v;
      origin[f.clave] = r.origin[f.clave];
    }
    const title = Object.fromEntries(r.levels.map(l => [l.ref, l.kind === 'privado' ? (l.id === 'comun' ? 'Datos comunes' : 'Privado') : l.titulo]));
    const last = {};
    if (kind === 'cliente') for (const h of history()) if (h.cliente === id && fs.existsSync(path.join(DIST, h.archivo))) last[h.maquina] = { fecha:h.fecha, compilacion:h.compilacion, bytes:h.bytes, archivo:h.archivo };
    return {
      nivel:kind, id, titulo:level.titulo, descripcion:level.descripcion, hereda:level.raw.hereda || 'base', privado:own[1],
      niveles:r.levels.filter(l => l.kind !== 'privado').map(l => ({ ref:l.ref, titulo:l.titulo })), titulos:title, propios:own, valor:value, origen:origin,
      modulos:Object.fromEntries(factory.modules.map(m => { const v = r.value.modulos?.[m.id] || {}, from = k => r.origin[`modulos.${m.id}.${k}`]; return [m.id, { activo:v.activo !== false, origen:from('activo') || '', opciones:Object.fromEntries((m.opciones || []).map(o => [o.id, { valor:v.opciones?.[o.id] || '', origen:from(`opciones.${o.id}`) || '' }])) }]; })),
      porDefecto:kind === 'cliente' ? { nombreCorto:shortName(r.value.nombre), 'fiscal.nombreComercial':r.value.nombre, 'ejecutable.nombre':r.value.nombre } : {},
      carta:r.menu ? menuToText(r.menu) : '', mesas:(r.value.mesas || []).reduce((n, z) => n + tableIds(z).length, 0),
      errores:r.errors, avisos:[...r.warnings, r.missing].filter(Boolean), archivos:last, maquinas:r.value.ejecutable?.maquinas || [], usan:factory.clientIds().filter(c => { try { return factory.levelsOf('cliente', c).some(l => l.ref === level.ref && c !== id); } catch (_) { return false; } }),
    };
  }

  // Construir ocupa el procesador unos segundos: va en un proceso aparte, de uno en uno.
  function startBuild(client, machines) {
    if (!factory.clientIds().includes(client)) throw new Error('no existe ese cliente');
    if (!Array.isArray(machines) || !machines.length || !machines.every(m => MACHINES[m])) throw new Error('elige al menos una máquina');
    const job = { id:jobs.length + 1, cliente:client, maquinas:machines, lineas:[], estado:'en cola', error:'' };
    jobs.push(job);
    queue = queue.then(() => new Promise(done => {
      job.estado = 'en marcha';
      const child = fork(path.join(FACTORY_DIR, 'fabrica.mjs'), ['construir', client, '--maquina', machines.join(',')], { silent:true, env:{ ...process.env, KOUZINA_DIST:DIST, KOUZINA_FABRICA_PRIVADO:factory.privateDir } });
      const lines = data => job.lineas.push(...String(data).split('\n').map(l => l.trim()).filter(l => l && !/^Wrote single/.test(l)));
      child.stdout.on('data', lines); child.stderr.on('data', lines);
      child.once('close', code => { job.estado = code === 0 ? 'hecho' : 'fallo'; if (code !== 0) job.error = job.lineas.slice(-3).join(' ') || 'no se pudo construir'; done(); });
    }));
    return job;
  }

  async function api(req, url) {
    const [, , resource, kind, id = '', key = ''] = url.pathname.split('/').map(decodeURIComponent);
    const body = async () => { const parts = []; let size = 0; for await (const c of req) { size += c.length; if (size > 25e6) throw new Error('el archivo pasa de 25 MB'); parts.push(c); } return Buffer.concat(parts); };
    const json = async () => JSON.parse(await body() || '{}');
    const route = `${req.method} ${resource}`;
    if (['nivel', 'imagen', 'carta'].includes(resource) && req.method !== 'POST') checkLevel(kind, id);
    if (route === 'GET estado') return overview();
    if (route === 'GET nivel') return detail(kind, id);
    if (route === 'PUT nivel') { const { clave, valor, heredar } = await json(); editor.set(kind, id, clave, heredar ? undefined : valor); return detail(kind, id); }
    if (route === 'POST nivel') { const made = editor.create(kind, await json()); return { id:made }; }
    if (route === 'PUT imagen') { editor.image(kind, id, key, await body()); return detail(kind, id); }
    if (route === 'PUT carta') { editor.menu(kind, id, (await body()).toString('utf8')); return detail(kind, id); }
    if (route === 'POST construir') { const { cliente, maquinas } = await json(); return startBuild(cliente, maquinas); }
    if (route === 'GET trabajo') { const job = jobs[Number(kind) - 1]; if (!job) throw new Error('no existe ese trabajo'); return job; }
    if (route === 'POST probar') { const { cliente } = await json(); return { url:(await preview(factory, cliente)).url }; }
    throw Object.assign(new Error('no existe'), { status:404 });
  }

  const server = http.createServer(async (req, res) => {
    const reply = (status, type, data, headers = {}) => { res.writeHead(status, { 'content-type':type, 'cache-control':'no-store', 'x-content-type-options':'nosniff', ...headers }); res.end(data); };
    try {
      // Solo esta página: ni otra web abierta en el navegador ni otro equipo de la red.
      if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return reply(403, 'text/plain', 'Abre la fábrica en http://127.0.0.1');
      const url = new URL(req.url, 'http://fabrica'), file = STATIC[url.pathname];
      if (file && req.method === 'GET') return reply(200, `${file[1]}; charset=utf-8`, fs.readFileSync(path.join(FACTORY_DIR, file[0])));
      if (url.pathname.startsWith('/imagen/') && req.method === 'GET') {
        const [, , kind, name, key] = url.pathname.split('/').map(decodeURIComponent), id = name === '-' ? '' : name;
        checkLevel(kind, id);
        const source = get(factory.resolve(kind, id).value, key);
        if (!source || !['marca.icono', 'marca.logoTique'].includes(key)) return reply(404, 'text/plain', 'sin imagen');
        return reply(200, 'image/png', url.searchParams.has('tique') ? printed(readPng(source)) : fs.readFileSync(source));
      }
      if (url.pathname.startsWith('/descargas/') && req.method === 'GET') {
        const source = path.join(DIST, path.normalize(decodeURIComponent(url.pathname.slice(11))));
        if (!source.startsWith(DIST + path.sep) || !source.endsWith('.zip') || !fs.existsSync(source)) return reply(404, 'text/plain', 'Ese ejecutable ya no está');
        res.writeHead(200, { 'content-type':'application/zip', 'content-length':fs.statSync(source).size, 'content-disposition':`attachment; filename="${path.basename(source)}"` });
        return fs.createReadStream(source).pipe(res);
      }
      if (!url.pathname.startsWith('/api/')) return reply(404, 'text/plain', 'No encontrado');
      if (req.headers['x-fabrica'] !== '1') return reply(403, 'application/json', '{"error":"petición no permitida"}');
      return reply(200, 'application/json; charset=utf-8', JSON.stringify(await api(req, url)));
    } catch (error) { return reply(error.status || 400, 'application/json; charset=utf-8', JSON.stringify({ error:error.message })); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', error => { if (error.code !== 'EADDRINUSE' || port >= 9220) return reject(error); port++; server.listen(port, '127.0.0.1'); });
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = `http://127.0.0.1:${port}/`;
  console.log(`Fábrica abierta en ${address}\nCtrl+C para cerrarla.`);
  if (open && !process.env.KOUZINA_NO_ABRIR) {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', address]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [address]];
    spawn(cmd, args, { stdio:'ignore', detached:true }).on('error', () => {}).unref();
  }
  return { server, url:address };
}

// El logo tal como sale por la impresora: en blanco y negro.
function printed(img) {
  const { width, height, data } = ticketLogo(img), bits = Buffer.from(data, 'base64'), out = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (bits[y * (width / 8) + (x >> 3)] & (0x80 >> (x & 7))) out.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  return encodePng({ width, height, data:out });
}
