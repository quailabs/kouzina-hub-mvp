// Lo que va dentro de un ejecutable: el servidor del local, la app ya con la identidad
// del cliente y su perfil. Es igual en Windows, Mac y Linux.
import fs from 'node:fs';
import path from 'node:path';
import { FACTORY_DIR, fileBase } from './herencia.mjs';
import { readPng, square, encodePng, encodeIco, encodeIcns, ticketLogo } from './imagen.mjs';
import { palette } from './paleta.mjs';
import { sha256 } from './node.mjs';

const ROOT = path.resolve(FACTORY_DIR, '..');
export const INSTALLER = path.join(ROOT, 'bridge', 'instalador.cjs');
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes:true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')])).sort();
const html = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' })[c]);
// Datos dentro de un <script>: sin «</script>» posibles.
const js = value => JSON.stringify(value, null, 2).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// Cambia trozos de un archivo de la app. Si el original ya no los tiene, se para:
// mejor eso que un ejecutable con el nombre a medias.
function swap(files, name, pairs) {
  let text = files.get(name).toString('utf8');
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`public/${name.slice(4)} ha cambiado y la fábrica ya no encuentra: ${from}`);
    text = text.replace(from, () => to);
  }
  files.set(name, Buffer.from(text));
}

const digest = files => sha256(Buffer.concat([...files].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([name, data]) => [Buffer.from(`${name}\0${data.length}\0`), data])));

// id vacío → instalador genérico, sin cliente.
export async function contentFor(factory, id = '') {
  const files = new Map();
  for (const f of fs.readdirSync(path.join(ROOT, 'bridge')).filter(f => f.endsWith('.mjs') && !f.startsWith('test-')).sort()) files.set(f, fs.readFileSync(path.join(ROOT, 'bridge', f)));
  files.set('conectar-impresora.sh', fs.readFileSync(path.join(ROOT, 'bridge', 'linux', 'conectar-impresora.sh')));
  for (const f of walk(path.join(ROOT, 'src'))) files.set(`src/${f}`, fs.readFileSync(path.join(ROOT, 'src', f)));
  files.set('src/package.json', Buffer.from('{ "type": "module" }\n'));
  const version = files.get('kouzina-local.mjs').toString('utf8').match(/export const VERSION = '([^']+)'/)[1];

  const perfil = id ? await factory.perfil(id) : null;
  const { value } = id ? factory.resolve('cliente', id) : factory.resolve('base');
  // Del cliente solo viajan sus imágenes, nunca las de otro.
  for (const f of walk(path.join(ROOT, 'public'))) if (!perfil || !f.startsWith('brand/') || f.startsWith(`brand/${perfil.local}/`)) files.set(`app/${f}`, fs.readFileSync(path.join(ROOT, 'public', f)));

  const icon = readPng(value.marca.icono);
  const art = { png:encodePng(square(icon, 512)), ico:encodeIco(icon), icns:encodeIcns(icon) };
  files.set('icono.ico', art.ico);
  files.set('icono.png', art.png);
  if (perfil) {
    if (value.marca.logoTique) perfil.tique.logo = ticketLogo(readPng(value.marca.logoTique));
    personalize(files, perfil, icon);
    files.set('perfil.json', Buffer.from(JSON.stringify(perfil, null, 1)));
  }
  // Un nombre de caché distinto en cada versión: los móviles y tablets se ponen al día solos.
  swap(files, 'app/sw.js', [["const CACHE = 'kouzina-hub-static-", `const CACHE = 'kouzina-hub-static-${digest(files).slice(0, 8)}-`]]);

  const node = value.ejecutable.node;
  const build = sha256(`${digest(files)} ${sha256(fs.readFileSync(INSTALLER))} ${node}`).slice(0, 8);
  const nombre = perfil?.nombre || 'Kouzina Local', archivo = value.ejecutable.nombre || nombre;
  const about = { version, build, node, cliente:id, nombre, archivo, base:perfil ? fileBase(archivo) : 'KouzinaLocal', producto:value.marca.producto, fabricante:value.fabricante?.marca || '', web:value.fabricante?.web || '' };
  files.set('manifest.json', Buffer.from(JSON.stringify({ ...about, files:[...files.keys()] })));
  return { files, about, perfil, art, machines:value.ejecutable.maquinas };
}

// La app con el nombre, el icono y los colores del cliente desde el primer instante,
// también sin conexión con el servidor.
function personalize(files, perfil, icon) {
  const { nombre, nombreCorto, local, marca } = perfil, color = palette(marca.color);
  const publico = { id:perfil.id, nombre, nombreCorto, local, tipo:perfil.tipo, marca, modulos:Object.fromEntries(Object.entries(perfil.modulos).map(([m, v]) => [m, { activo:v.activo }])), fabricante:{ marca:perfil.fabricante.marca || '', web:perfil.fabricante.web || '' } };
  files.set('app/perfil.js', Buffer.from(`// ${nombre.replace(/[\r\n\u2028\u2029]/g, ' ')}: archivo generado por la fábrica de ejecutables.\nwindow.KOUZINA_PERFIL = ${js(publico)};\n`));
  swap(files, 'app/index.html', [
    ['content="#173f33"', `content="${color.dark}"`],
    ['content="Kouzina Hub: carta QR, mesas, comandas y caja para restaurantes pequeños."', `content="${html(nombre)}: carta, mesas, comandas y caja."`],
    ['name="application-name" content="Kouzina Hub"', `name="application-name" content="${html(nombre)}"`],
    ['<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">', '<link rel="icon" href="/assets/icon-192.png" type="image/png">'],
    ['<link rel="apple-touch-icon" href="/assets/icon-192.png">', `<link rel="apple-touch-icon" href="/assets/icon-apple.png">\n  <meta name="apple-mobile-web-app-title" content="${html(nombreCorto)}">`],
    ['<link rel="stylesheet" href="/styles.css">', `<link rel="stylesheet" href="/styles.css">\n  <style>:root{--brand:${color.brand};--brand-dark:${color.dark};--brand-soft:${color.soft}}</style>`],
    ['<title>Kouzina Hub</title>', `<title>${html(nombre)} · ${html(marca.producto)}</title>`],
    ['<div class="brand-mark" aria-hidden="true">k<span>h</span></div>', '<div class="brand-mark is-client" aria-hidden="true"><img src="/assets/icon-192.png" alt=""></div>'],
    ['<strong>KOUZINA HUB</strong><span id="venueName"></span>', `<strong>${html(nombre.toUpperCase())}</strong><span id="venueName">${html(marca.producto.toUpperCase())}</span>`],
    ['<span>Kouzina Hub</span><span>Pedido claro. Cocina sincronizada.</span>', `<span>${html(nombre)}</span><span>${html([marca.producto, marca.lema].filter(Boolean).join(' · '))}</span>`],
  ]);
  const start = `/?shop=${encodeURIComponent(local)}`;
  files.set('app/manifest.webmanifest', Buffer.from(JSON.stringify({ ...JSON.parse(files.get('app/manifest.webmanifest')), id:start, name:nombre, short_name:nombreCorto, start_url:start, theme_color:color.dark }, null, 2)));
  const icon192 = encodePng(square(icon, 192));
  files.set('app/assets/icon-192.png', icon192);
  files.set('app/assets/icon-512.png', encodePng(square(icon, 512)));
  files.set('app/assets/icon-apple.png', encodePng(onWhite(square(icon, 180))));
  files.set('app/assets/favicon.svg', Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><image width="192" height="192" href="data:image/png;base64,${icon192.toString('base64')}"/></svg>`));
}

// iPhone pinta de negro lo transparente.
function onWhite({ width, height, data }) {
  const out = Buffer.alloc(data.length, 255);
  for (let i = 0; i < data.length; i += 4) { const a = data[i + 3] / 255; for (let k = 0; k < 3; k++) out[i + k] = Math.round(data[i + k] * a + 255 * (1 - a)); }
  return { width, height, data:out };
}
