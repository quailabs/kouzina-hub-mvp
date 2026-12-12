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
