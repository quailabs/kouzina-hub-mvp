// Construye KouzinaLocal.exe: un único ejecutable para Windows con Node.js,
// el servidor del local, la app y la lógica del TPV dentro.
//
//   node bridge/windows/build-exe.mjs            → dist/KouzinaLocal.exe
//
// Usa Node Single Executable Applications (https://nodejs.org/api/single-executable-applications.html):
// descarga el node.exe oficial de la MISMA versión que el Node que ejecuta
// este script, prepara el blob con los archivos y lo inyecta con postject.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT = path.resolve(process.env.KOUZINA_DIST || path.join(ROOT, 'dist'));
const WORK = path.join(OUT, '.build-exe');
const NODE_VERSION = process.version;           // p. ej. v22.12.0
const SENTINEL = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
});

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

// 1) Archivos que van dentro: servidor, app (public/) y lógica (src/).
const assets = {};
const files = [];
const add = (name, abs) => { assets[name] = abs; files.push(name); };
add('kouzina-local.mjs', path.join(ROOT, 'bridge', 'kouzina-local.mjs'));
add('kouzina-print-bridge.mjs', path.join(ROOT, 'bridge', 'kouzina-print-bridge.mjs'));
add('netjoin.mjs', path.join(ROOT, 'bridge', 'netjoin.mjs'));
add('xades.mjs', path.join(ROOT, 'bridge', 'xades.mjs'));
for (const f of walk(path.join(ROOT, 'public'))) add(`app/${f}`, path.join(ROOT, 'public', f));
for (const f of walk(path.join(ROOT, 'src'))) add(`src/${f}`, path.join(ROOT, 'src', f));
const hash = crypto.createHash('sha256');
for (const name of files) hash.update(name).update(fs.readFileSync(assets[name]));
// El instalador también cuenta: cada cambio suyo es una compilación distinta.
hash.update(fs.readFileSync(path.join(ROOT, 'bridge', 'windows', 'sea-main.cjs')));
const version = (fs.readFileSync(assets['kouzina-local.mjs'], 'utf8').match(/export const VERSION = '([^']+)'/) || [])[1] || '0';
const manifestPath = path.join(WORK, 'manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify({ version, hash: hash.digest('hex'), files }));
assets['manifest.json'] = manifestPath;

// 2) Blob SEA.
const config = path.join(WORK, 'sea-config.json');
const blob = path.join(WORK, 'sea-prep.blob');
fs.writeFileSync(config, JSON.stringify({
  main: path.join(HERE, 'sea-main.cjs'), output: blob,
  disableExperimentalSEAWarning: true, useCodeCache: false, useSnapshot: false, assets,
}, null, 2));
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });

// 3) node.exe oficial de Windows (misma versión), verificado con SHASUMS256.
const cacheDir = path.join(OUT, '.cache');
fs.mkdirSync(cacheDir, { recursive: true });
const nodeExe = path.join(cacheDir, `node-${NODE_VERSION}-win-x64.exe`);
if (!fs.existsSync(nodeExe)) {
  const base = `https://nodejs.org/dist/${NODE_VERSION}`;
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const want = (sums.split('\n').find(l => l.endsWith(' win-x64/node.exe')) || '').split(/\s+/)[0];
  if (!want) throw new Error(`No hay node.exe para ${NODE_VERSION}`);
  console.log(`Descargando node.exe ${NODE_VERSION}…`);
  const buf = Buffer.from(await (await fetch(`${base}/win-x64/node.exe`)).arrayBuffer());
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== want) throw new Error('La suma SHA-256 de node.exe no coincide');
  fs.writeFileSync(nodeExe, buf);
}

// 4) Inyectar el blob.
fs.mkdirSync(OUT, { recursive: true });
const exe = path.join(OUT, 'KouzinaLocal.exe');
fs.copyFileSync(nodeExe, exe);
// npx es npx.cmd en Windows: se lanza con shell y rutas entre comillas.
const q = s => `"${s}"`;
execFileSync(['npx --yes postject@1.0.0-alpha.6', q(exe), 'NODE_SEA_BLOB', q(blob), '--sentinel-fuse', SENTINEL].join(' '), { stdio: 'inherit', shell: true });
fs.rmSync(WORK, { recursive: true, force: true });
console.log(`\nListo: ${exe} (${(fs.statSync(exe).size / 1048576).toFixed(1)} MB, Kouzina Local ${version}, Node ${NODE_VERSION})`);
