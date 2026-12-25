// Abre la app de un cliente sin instalar nada: el mismo contenido que lleva su
// ejecutable, con una carpeta de datos temporal y en otro puerto.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { contentFor } from './contenido.mjs';

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const running = new Map();

export async function preview(factory, id) {
  running.get(id)?.stop();
  const { files, about } = await contentFor(factory, id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `kouzina-prueba-${id}-`));
  for (const [name, data] of files) { const file = path.join(dir, 'programa', name); fs.mkdirSync(path.dirname(file), { recursive:true }); fs.writeFileSync(file, data); }
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(dir, 'programa', 'kouzina-local.mjs')], { stdio:['ignore', 'ignore', 'pipe'], env:{ ...process.env, KOUZINA_DATA_DIR:path.join(dir, 'datos', id), KOUZINA_BRIDGE_CONFIG:path.join(dir, 'config.json'), KOUZINA_BRIDGE_PORT:String(port), KOUZINA_BRIDGE_HOST:'127.0.0.1', KOUZINA_BUILD:about.build } });
  let problem = '';
  child.stderr.on('data', d => { problem += d; });
  const stop = () => { running.delete(id); child.kill(); fs.rmSync(dir, { recursive:true, force:true, maxRetries:5 }); };
  running.set(id, { stop });
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) break;
    if (await fetch(`${url}api/hub/info`).then(r => r.ok, () => false)) return { url, stop };
    await new Promise(r => setTimeout(r, 200));
  }
  stop();
  throw new Error(`La prueba no arrancó. ${problem.trim().split('\n').slice(0, 3).join(' ')}`);
}
const stopAll = () => { for (const { stop } of running.values()) stop(); };
process.once('exit', stopAll);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
