// Node.js oficial de cada máquina, descargado de nodejs.org y comprobado con su suma SHA-256.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

export const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

async function download(url) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw Object.assign(new Error(`respuesta ${r.status}`), { final:r.status < 500 });
      return Buffer.from(await r.arrayBuffer());
    } catch (error) { last = error; if (error.final) break; await new Promise(done => setTimeout(done, 2000 * 2 ** i)); }
  }
  throw new Error(`No se pudo descargar ${url}: ${last.cause?.message || last.message}`);
}

function untar(buf, wanted) {
  for (let at = 0; at + 512 <= buf.length;) {
    const name = buf.toString('utf8', at, at + 100).replace(/\0.*$/s, ''), size = parseInt(buf.toString('latin1', at + 124, at + 136), 8) || 0;
    if (!name) break;
    if (name.endsWith(wanted)) return Buffer.from(buf.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`el archivo de Node.js no trae ${wanted}`);
}

// Ruta del binario de Node.js de esa versión para esa máquina (win-x64, linux-x64, darwin-arm64…).
export async function officialNode(version, target, cacheDir, log = () => {}) {
  const windows = target.startsWith('win-');
  const file = path.join(cacheDir, `node-v${version}-${target}${windows ? '.exe' : ''}`);
  if (fs.existsSync(file)) return file;
  const base = `https://nodejs.org/dist/v${version}`, remote = windows ? `${target}/node.exe` : `node-v${version}-${target}.tar.gz`;
  log(`Descargando Node.js ${version} para ${target}…`);
  const sums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
  const want = (sums.split('\n').find(line => line.endsWith(`  ${remote}`)) || '').split(/\s+/)[0];
  if (!want) throw new Error(`Node.js ${version} no existe para ${target}`);
  const data = await download(`${base}/${remote}`);
  if (sha256(data) !== want) throw new Error(`La suma SHA-256 de ${remote} no coincide: descarga dañada`);
  fs.mkdirSync(cacheDir, { recursive:true });
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, windows ? data : untar(zlib.gunzipSync(data), '/bin/node'), { mode:0o755 });
  fs.renameSync(tmp, file); // nunca queda a medias
  return file;
}
