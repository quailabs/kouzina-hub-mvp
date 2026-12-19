// Prueba sin hardware: un servidor TCP hace de impresora en 127.0.0.1.
import assert from 'node:assert/strict';
import net from 'node:net';
import { createBridgeServer, isPrivateIPv4, enqueue } from './kouzina-print-bridge.mjs';

const received = [];
const printer = net.createServer(sock => { const chunks = []; sock.on('data', c => chunks.push(c)); sock.on('end', () => received.push(Buffer.concat(chunks))); });
await new Promise(r => printer.listen(0, '127.0.0.1', r));
const printerPort = printer.address().port;
const bridge = createBridgeServer({ token: 'test-token-1234567890' });
await new Promise(r => bridge.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${bridge.address().port}`;

assert.equal((await fetch(`${base}/status`)).status, 401);
const st = await fetch(`${base}/status`, { headers: { 'x-kouzina-token': 'test-token-1234567890' } });
assert.equal(st.status, 200);
const pre = await fetch(`${base}/print`, { method: 'OPTIONS', headers: { origin: 'https://x.workers.dev' } });
assert.equal(pre.headers.get('access-control-allow-private-network'), 'true');

const ticket = Buffer.from([0x1b, 0x40, 0x48, 0x6f, 0x6c, 0x61, 0x0a, 0x1b, 0x70, 0x00, 0x19, 0xfa]);
const ok = await fetch(`${base}/print`, { method: 'POST', headers: { 'x-kouzina-token': 'test-token-1234567890', 'content-type': 'application/json' }, body: JSON.stringify({ host: '127.0.0.1', port: printerPort, data: ticket.toString('base64') }) });
assert.equal(ok.status, 200, await ok.clone().text());
await new Promise(r => setTimeout(r, 100));
assert.deepEqual(received[0], ticket);

const pub = await fetch(`${base}/print`, { method: 'POST', headers: { 'x-kouzina-token': 'test-token-1234567890' }, body: JSON.stringify({ host: '8.8.8.8', port: 9100, data: ticket.toString('base64') }) });
assert.equal(pub.status, 400);
assert.equal(isPrivateIPv4('192.168.1.50'), true);
assert.equal(isPrivateIPv4('172.32.0.1'), false);

let calls = 0;
const r = await enqueue('10.0.0.9', 9100, ticket, { send: async () => { if (++calls < 3) throw new Error('sin papel'); }, baseDelayMs: 1 });
assert.equal(r.attempts, 3);

bridge.close(); printer.close();
console.log('bridge: todas las pruebas OK');

// --- v1.1: impresoras del sistema y búsqueda en red ---
import { listSystemPrinters, sendSystem, scanNetwork, localSubnets, psArgs } from './kouzina-print-bridge.mjs';
{
  const calls = [];
  const fakeExec = async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return cmd === 'powershell.exe' && !opts ? '[{"Name":"EPSON TM-T20III","DriverName":"EPSON TM-T20III Receipt","PortName":"USB001"},{"Name":"Microsoft Print to PDF"}]' : ''; };
  const printers = await listSystemPrinters({ platform: 'win32', exec: fakeExec });
  assert.deepEqual(printers.map(p => p.name), ['EPSON TM-T20III', 'Microsoft Print to PDF']);
  await sendSystem('EPSON TM-T20III', Buffer.from([0x1b, 0x40]), { platform: 'win32', exec: fakeExec });
  const job = calls.at(-1);
  assert.equal(job.opts.env.KZ_PRINTER, 'EPSON TM-T20III');               // nombre por variable, no interpolado
  const script = Buffer.from(job.args.at(-1), 'base64').toString('utf16le');
  assert.match(script, /pDataType = "RAW"/);
  assert.equal(psArgs('x').at(-2), '-EncodedCommand');
  await sendSystem('Cocina', Buffer.from('a'), { platform: 'linux', exec: fakeExec });
  assert.deepEqual(calls.at(-1).args.slice(0, 4), ['-d', 'Cocina', '-o', 'raw']);

  // Servidor: imprime en cola del sistema solo si la impresora existe
  const printed = [];
  const srv = createBridgeServer({ token: 'test-token-1234567890', listPrinters: async () => [{ name: 'EPSON TM-T20III' }], sendToSystem: async (name, d) => printed.push([name, d.length]), scan: async () => [{ host: '192.168.1.50', port: 9100 }] });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${srv.address().port}`;
  const H = { 'x-kouzina-token': 'test-token-1234567890' };
  assert.equal((await (await fetch(`${b2}/printers`, { headers: H })).json()).printers[0].name, 'EPSON TM-T20III');
  assert.equal((await (await fetch(`${b2}/scan`, { headers: H })).json()).printers[0].host, '192.168.1.50');
  const okSys = await fetch(`${b2}/print`, { method: 'POST', headers: H, body: JSON.stringify({ printer: 'EPSON TM-T20III', data: Buffer.from([1, 2, 3]).toString('base64') }) });
  assert.equal(okSys.status, 200); assert.deepEqual(printed, [['EPSON TM-T20III', 3]]);
  const unknown = await fetch(`${b2}/print`, { method: 'POST', headers: H, body: JSON.stringify({ printer: 'Otra', data: 'AQ==' }) });
  assert.equal(unknown.status, 400);
  srv.close();

  // Búsqueda: solo /24 privadas propias, y encuentra los hosts con el puerto abierto
  assert.deepEqual(localSubnets({ eth0: [{ family: 'IPv4', address: '192.168.1.23', internal: false }], lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], wan: [{ family: 'IPv4', address: '85.1.2.3', internal: false }] }), ['192.168.1']);
  const found = await scanNetwork({ subnets: ['192.168.1'], probeFn: async h => h === '192.168.1.50' || h === '192.168.1.9' });
  assert.deepEqual(found.map(f => f.host), ['192.168.1.9', '192.168.1.50']);
  console.log('bridge v1.1: impresoras del sistema y búsqueda OK');
}

// El código de vinculación se conserva entre reinicios.
{
  const { loadOrCreateConfig } = await import('./kouzina-print-bridge.mjs');
  const file = `${(await import('node:os')).tmpdir()}/kz-token-${Date.now()}.json`;
  assert.equal(loadOrCreateConfig(file).token, loadOrCreateConfig(file).token);
  console.log('bridge: código de vinculación persistente OK');
}
