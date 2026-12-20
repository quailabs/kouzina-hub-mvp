// Carta: alta, edición y baja de productos en el servidor del local.
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kzrc-'));
const jobs = [];
const printer = net.createServer(s => { const c = []; s.on('data', d => c.push(d)); s.on('end', () => jobs.push(Buffer.concat(c))); });
await new Promise(r => printer.listen(0, '127.0.0.1', r));
const port = 9400 + Math.floor(Math.random() * 400);
const env = { ...process.env, KOUZINA_BRIDGE_CONFIG: path.join(dir, 'bridge.json'), KOUZINA_DATA_DIR: path.join(dir, 'data'), KOUZINA_BRIDGE_HOST: '127.0.0.1', KOUZINA_BRIDGE_PORT: String(port), KOUZINA_CLOUD_URL: '' };
const srv = spawn('node', ['bridge/kouzina-local.mjs'], { env, stdio: 'ignore' });
const api = (p, o = {}) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { 'content-type': 'application/json' }, ...o });
for (let i = 0; i < 50; i++) { try { await api('/api/state?shop=el-rincon'); break; } catch (_) { await new Promise(r => setTimeout(r, 100)); } }
const wait = async n => { for (let i = 0; i < 40 && jobs.length < n; i++) await new Promise(r => setTimeout(r, 100)); };
const act = async a => { const r = await api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify(a) }); assert.equal(r.status, 200, JSON.stringify(await r.clone().json())); return r.json(); };
try {
  await act({ type: 'menu.item.save', id: 'cafe-con-leche-ab12', name: 'Café con leche', price: 1.8, vatRate: '', description: '', categoryId: '', categoryName: 'Bebidas calientes' });
  let st = (await (await api('/api/state?shop=el-rincon')).json()); st = st.state || st;
  const cat = st.menu.find(c => c.name === 'Bebidas calientes');
  assert.ok(cat && cat.items.some(i => i.id === 'cafe-con-leche-ab12' && i.price === 1.8 && i.vatRate === undefined), 'producto nuevo en categoría nueva');
  await act({ type: 'menu.item.save', id: 'cafe-con-leche-ab12', name: 'Café con leche grande', price: '2.3', vatRate: 21, description: 'Taza XL', categoryId: st.menu[0].id });
  st = (await (await api('/api/state?shop=el-rincon')).json()); st = st.state || st;
  const moved = st.menu[0].items.find(i => i.id === 'cafe-con-leche-ab12');
  assert.ok(moved && moved.name === 'Café con leche grande' && moved.price === 2.3 && moved.vatRate === 21, 'editar nombre, precio, IVA y categoría');
  assert.ok(!st.menu.find(c => c.name === 'Bebidas calientes').items.length, 'sale de la categoría anterior');
  const bad = await api('/api/action?shop=el-rincon', { method: 'POST', body: JSON.stringify({ type: 'menu.item.save', id: 'x', name: '', price: 1, categoryId: st.menu[0].id }) });
  assert.equal(bad.status, 400, 'sin nombre se rechaza');
  await act({ type: 'menu.item.remove', id: 'cafe-con-leche-ab12' });
  st = (await (await api('/api/state?shop=el-rincon')).json()); st = st.state || st;
  assert.ok(!st.menu.some(c => c.items.some(i => i.id === 'cafe-con-leche-ab12')), 'eliminar');
  console.log('carta: añadir, editar, mover y eliminar productos (sin internet) OK');
} finally { srv.kill(); printer.close(); fs.rmSync(dir, { recursive: true, force: true }); }
process.exit(0);
