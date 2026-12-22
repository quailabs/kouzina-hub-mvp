// Impresora con IP de fábrica en otra red: detección, script de Windows y
// aviso offSubnet del servidor del local.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isOffSubnet, joinPrinterNetwork, windowsScript } from '../bridge/netjoin.mjs';
import { createLocalServer } from '../bridge/kouzina-local.mjs';

assert.equal(isOffSubnet('192.168.123.100', ['192.168.1']), true);
assert.equal(isOffSubnet('192.168.1.200', ['192.168.1']), false);
assert.equal(isOffSubnet('8.8.8.8', ['192.168.1']), false);
const ps = windowsScript('192.168.123.100');
assert.match(ps, /\$net = '192\.168\.123'/);
assert.match(ps, /dhcpstaticipcoexistence=enabled/);
assert.match(ps, /if \(\$n -eq 100\)/);

// Fuera de Windows no se toca la red; en Windows se lanza PowerShell con RunAs.
assert.equal((await joinPrinterNetwork('192.168.123.100', { platform: 'darwin', subnets: () => ['192.168.1'] })).ok, false);
// Linux: primero sin permisos y, si no deja, con pkexec.
{
  let nets = ['192.168.1']; const calls = [];
  const r = await joinPrinterNetwork('192.168.123.100', { platform: 'linux', subnets: () => nets, wait: async () => {},
    run: async (cmd, args) => { calls.push(cmd); if (cmd === 'sh') return { code: 5 }; nets = ['192.168.1', '192.168.123']; return { code: 0 }; } });
  assert.equal(r.ok, true);
  assert.deepEqual(calls, ['sh', 'pkexec']);
  assert.match(calls.length && (await joinPrinterNetwork('192.168.123.100', { platform: 'linux', subnets: () => ['192.168.1'], run: async () => ({ code: 5 }) })).error, /conectar-impresora\.sh" 192\.168\.123\.100/);
}
let nets = ['192.168.1'], calls = [];
const r = await joinPrinterNetwork('192.168.123.100', { platform: 'win32', subnets: () => nets, wait: async () => {},
  run: async (cmd, args) => { calls.push([cmd, args.join(' ')]); nets = ['192.168.1', '192.168.123']; return { code: 0, out: '' }; } });
assert.equal(r.ok, true);
assert.equal(calls[0][0], 'powershell');
assert.match(calls[0][1], /-Verb RunAs/);
const denied = await joinPrinterNetwork('192.168.123.100', { platform: 'win32', subnets: () => ['192.168.1'], run: async () => ({ code: 10, out: '' }) });
assert.match(denied.error, /no dio permiso/);

// El servidor avisa de que la impresora está en otra red y deja unirse desde el propio ordenador.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kz-netjoin-'));
let joined = 0;
const { server, saveHardware } = await createLocalServer({
  config: { shop: 'el-rincon', token: 't' }, dataDir: dir, log: () => {},
  printNetwork: async () => { throw new Error('la impresora 192.168.123.100:9100 no responde'); },
  offSubnet: host => host.startsWith('192.168.123.'),
  joinNetwork: async () => { joined++; return { ok: true }; },
});
saveHardware([{ id: 'cash', enabled: true, connection: 'network', address: '192.168.123.100', port: 9100, protocol: 'escpos' }]);
await new Promise(res => server.listen(0, '127.0.0.1', res));
const base = `http://127.0.0.1:${server.address().port}`;
const p = await (await fetch(`${base}/api/print`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ station: 'cash', ticket: { lines: ['hola'] } }) })).json();
assert.equal(p.offSubnet, true);
assert.match(p.error, /otra red \(192\.168\.123\.x\)/);
const j = await fetch(`${base}/api/hub/join-network`, { method: 'POST', body: JSON.stringify({ station: 'cash' }) });
assert.equal(j.status, 200);
assert.equal(joined, 1);
server.close();
console.log('red de la impresora: detecta la IP de fábrica en otra red y se une a ella OK');
process.exit(0);
