// node test/loyalty.test.mjs — tarjeta de fidelidad: sellos con fecha, pase .pkpass firmado
// (verificado con openssl), servicio web de Apple Wallet y Google Wallet simulado.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import worker, { RestaurantRoom } from '../src/worker.js';
import { applyStamps, crc32, zipStore, cmsSignDetached, sanitizeLoyaltyConfig, buildPassJson, hexToRgb, normalizeCode, signJwt, isPublicLoyaltyPath } from '../src/loyalty.js';

// Sellos: cada uno con su fecha y hora; al completar pasa a premio y sobra lo demás
let card = { serial:'ABCD2345', stamps:0, stampLog:[], cycles:[], rewardsAvailable:0 };
card = applyStamps(card, 3, 10, 1000);
assert.deepEqual(card.stampLog, [1000, 1000, 1000]); assert.equal(card.stamps, 3); assert.equal(card.earned, 0);
card = applyStamps(card, 8, 10, 2000);
assert.equal(card.earned, 1); assert.equal(card.rewardsAvailable, 1); assert.equal(card.stamps, 1);
assert.deepEqual(card.stampLog, [2000]); assert.equal(card.cycles[0].stamps.length, 10); assert.equal(card.cycles[0].stamps[2], 1000);
assert.equal(normalizeCode(' ab-cd 2345 '), 'ABCD2345');
assert.equal(hexToRgb('#A8322A'), 'rgb(168, 50, 42)');
const cfg = sanitizeLoyaltyConfig({ stampsRequired:99, colors:{ background:'red', foreground:'#ffffff' }, programName:'' });
assert.equal(cfg.stampsRequired, 20); assert.equal(cfg.colors.background, '#A8322A'); assert.equal(cfg.colors.foreground, '#FFFFFF'); assert.equal(cfg.programName, 'Tarjeta de fidelidad');

// CRC y ZIP (unzip -t debe aceptarlo)
assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-loyalty-'));
fs.writeFileSync(path.join(tmp, 't.zip'), zipStore([{ name:'a.txt', data:new TextEncoder().encode('hola') }, { name:'b.json', data:new TextEncoder().encode('{}') }]));
execFileSync('unzip', ['-t', path.join(tmp, 't.zip')]);

// Certificados de prueba: CA (hace de WWDR) + certificado del Pass Type ID
const sh = (...a) => execFileSync('openssl', a, { cwd:tmp, stdio:'pipe' });
sh('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Test WWDR');
sh('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'pass.key', '-out', 'pass.csr', '-subj', '/UID=pass.test.kouzina/CN=Pass Type ID: pass.test.kouzina/OU=TEAM123');
sh('x509', '-req', '-in', 'pass.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'pass.pem', '-days', '2');
sh('pkcs8', '-topk8', '-nocrypt', '-in', 'pass.key', '-out', 'pass.p8');
const read = f => fs.readFileSync(path.join(tmp, f), 'utf8');
const certPem = read('pass.pem'), keyPem = read('pass.p8'), caPem = read('ca.pem');

// Firma CMS separada, verificada con openssl
const manifest = new TextEncoder().encode('{"pass.json":"abc"}');
fs.writeFileSync(path.join(tmp, 'manifest.json'), manifest);
fs.writeFileSync(path.join(tmp, 'signature'), await cmsSignDetached(manifest, { certPem, keyPem, chainPems:[caPem] }));
sh('cms', '-verify', '-binary', '-inform', 'DER', '-in', 'signature', '-content', 'manifest.json', '-CAfile', 'ca.pem', '-purpose', 'any', '-out', '/dev/null');
fs.writeFileSync(path.join(tmp, 'manifest.json'), '{"pass.json":"tampered"}');
assert.throws(() => sh('cms', '-verify', '-binary', '-inform', 'DER', '-in', 'signature', '-content', 'manifest.json', '-CAfile', 'ca.pem', '-purpose', 'any', '-out', '/dev/null'));

// JWT RS256 (Google Wallet) verificable con la clave pública
const jwt = await signJwt({ a:1 }, keyPem);
const [h, p, s] = jwt.split('.');
fs.writeFileSync(path.join(tmp, 'jwt.data'), `${h}.${p}`); fs.writeFileSync(path.join(tmp, 'jwt.sig'), Buffer.from(s, 'base64url'));
sh('x509', '-in', 'pass.pem', '-pubkey', '-noout', '-out', 'pub.pem');
sh('dgst', '-sha256', '-verify', 'pub.pem', '-signature', 'jwt.sig', 'jwt.data');

// R2 y Durable Object en memoria
class FakeR2 { constructor() { this.o = new Map(); } async put(k, b) { this.o.set(k, new Uint8Array(b instanceof Uint8Array ? b : await new Response(b).arrayBuffer())); } async delete(k) { this.o.delete(k); } async get(k) { const b = this.o.get(k); return b ? { size:b.length, httpEtag:'"e"', body:new Blob([b]).stream(), writeHttpMetadata:h => h.set('content-type', 'image/png'), arrayBuffer:async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) } : null; } }
const store = new Map();
const ctx = { id:{ toString:() => 'r1' }, waitUntil() {},
  storage:{ get:async k => structuredClone(store.get(k)), put:async (k, v) => { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) store.set(a, structuredClone(b)); else store.set(k, structuredClone(v)); },
    delete:async k => store.delete(k), list:async ({ prefix }) => new Map([...store].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])), getAlarm:async () => null, setAlarm:async () => {} },
  blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} };
const MEDIA = new FakeR2();
const pushes = [];
const env = { MEDIA, APPLE_PASS_TYPE_ID:'pass.test.kouzina', APPLE_TEAM_ID:'TEAM123', APPLE_PASS_CERT:certPem, APPLE_PASS_KEY:keyPem, APPLE_WWDR_CERT:caPem,
  APNS_CERT:{ fetch:async (url, init) => { pushes.push({ url, init }); return new Response('{}', { status:200 }); } } };
const room = new RestaurantRoom(ctx, env); await room.ready;
env.RESTAURANT_ROOM = { idFromName:x => x, get:() => room }; env.ASSETS = { fetch:() => new Response('asset') };
const api = (p, init) => worker.fetch(new Request(`https://kh.test${p}`, init), env);
const post = (p, body, headers = {}) => api(p, { method:'POST', headers:{ 'content-type':'application/json', ...headers }, body:JSON.stringify(body) });

// Sin activar, no hay altas
assert.equal((await post('/api/loyalty/join?shop=los-portales', { name:'Ana', consent:true })).status, 409);
let res = await api('/api/loyalty/config?shop=los-portales', { method:'PUT', body:JSON.stringify({ enabled:true, businessName:'Los Portales', reward:'Café gratis', pin:'1234' }) });
assert.equal(res.status, 200);
assert.equal(room.state.loyalty.enabled, true);
assert.equal(JSON.stringify(room.state).includes('1234'), false, 'el PIN no va en el estado público');

// Imágenes (PNG) a R2
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...new Array(100).fill(1)]);
for (const q of ['kind=icon', 'kind=logo', 'kind=background', ...Array.from({ length:11 }, (_, i) => `kind=strip&n=${i}`)])
  assert.equal((await api(`/api/loyalty/asset?shop=los-portales&${q}`, { method:'PUT', headers:{ 'x-loyalty-pin':'1234' }, body:png })).status, 200, q);
assert.equal((await api('/api/loyalty/asset?shop=los-portales&kind=icon', { method:'PUT', headers:{ 'x-loyalty-pin':'1234' }, body:'not png' })).status, 400);
assert.equal((await api('/api/loyalty/asset?shop=los-portales&kind=icon', { method:'PUT', body:png })).status, 401);
assert.equal(room.state.loyalty.assets.strips.length, 11);
assert.match(room.state.loyalty.assets.strips[3], /^\/media\/los-portales\/loyalty\/photo-strip3-[a-z0-9]+\.png$/);
assert.equal((await api(room.state.loyalty.assets.icon)).status, 200, 'se sirve desde /media');

// Alta del cliente
assert.equal((await post('/api/loyalty/join?shop=los-portales', {})).status, 400);
res = await post('/api/loyalty/join?shop=los-portales', { name:'Ana García', consent:true });
const { card:joined, token } = await res.json();
assert.match(joined.serial, /^[A-Z2-9]{8}$/);
assert.equal(room.state.loyalty.stats.members, 1);
assert.equal(joined.name, `Cliente ${joined.serial.slice(0, 4)}`, 'anónima: no se guarda el nombre');
assert.equal(JSON.stringify([...store.values()]).includes('Ana'), false, 'no se guarda ningún dato personal');
assert.equal((await api(`/api/loyalty/card?shop=los-portales&serial=${joined.serial}&token=mal`)).status, 404);

// Sellar requiere PIN
assert.equal((await post('/api/loyalty/stamp?shop=los-portales', { code:joined.serial, count:1 })).status, 401);
const PIN = { 'x-loyalty-pin':'1234' };
res = await post('/api/loyalty/stamp?shop=los-portales', { code:joined.serial.toLowerCase(), count:4 }, PIN);
assert.equal(res.status, 200);
let out = await res.json();
assert.equal(out.card.stamps, 4); assert.equal(out.card.stampLog.length, 4); assert.ok(out.card.stampLog.every(t => Math.abs(t - Date.now()) < 5000));

// El cliente ve sus sellos con fecha
res = await api(`/api/loyalty/card?shop=los-portales&serial=${joined.serial}&token=${token}`);
out = await res.json(); assert.equal(out.card.stampLog.length, 4); assert.equal(out.config.colors.background, '#A8322A');

// .pkpass: ZIP válido, manifest con SHA-1 correctos y firma verificable
res = await api(`/api/loyalty/pkpass?shop=los-portales&serial=${joined.serial}&token=${token}`);
assert.equal(res.status, 200); assert.equal(res.headers.get('content-type'), 'application/vnd.apple.pkpass');
fs.writeFileSync(path.join(tmp, 'card.pkpass'), new Uint8Array(await res.arrayBuffer()));
const passDir = path.join(tmp, 'pass'); fs.mkdirSync(passDir);
execFileSync('unzip', ['-q', path.join(tmp, 'card.pkpass'), '-d', passDir]);
const passJson = JSON.parse(fs.readFileSync(path.join(passDir, 'pass.json'), 'utf8'));
assert.equal(passJson.serialNumber, joined.serial); assert.equal(passJson.webServiceURL, 'https://kh.test/wallet/los-portales/');
assert.equal(passJson.storeCard.headerFields[0].value, '4 / 10');
assert.match(passJson.storeCard.backFields.find(f => f.key === 'stamplog').value, /^Sello 1 · \d\d\/\d\d\/\d\d,? \d\d:\d\d/);
const man = JSON.parse(fs.readFileSync(path.join(passDir, 'manifest.json'), 'utf8'));
for (const f of ['pass.json', 'icon.png', 'icon@2x.png', 'logo.png', 'strip.png']) {
  const digest = execFileSync('openssl', ['dgst', '-sha1', '-r', path.join(passDir, f)]).toString().split(' ')[0];
  assert.equal(man[f], digest, f);
}
execFileSync('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', path.join(passDir, 'signature'), '-content', path.join(passDir, 'manifest.json'), '-CAfile', path.join(tmp, 'ca.pem'), '-purpose', 'any', '-out', '/dev/null'], { stdio:'pipe' });

// Servicio web de Apple Wallet
const ws = `/wallet/los-portales/v1/devices/dev1/registrations/pass.test.kouzina`;
const auth = { authorization:`ApplePass ${token}` };
assert.equal((await post(`${ws}/${joined.serial}`, { pushToken:'tok1' }, { authorization:'ApplePass mal' })).status, 401);
assert.equal((await post(`${ws}/${joined.serial}`, { pushToken:'tok1' }, auth)).status, 201);
assert.equal((await post(`${ws}/${joined.serial}`, { pushToken:'tok1' }, auth)).status, 200);
res = await api(`${ws}?passesUpdatedSince=0`); assert.equal(res.status, 200);
const upd = await res.json(); assert.deepEqual(upd.serialNumbers, [joined.serial]);
assert.equal((await api(`${ws}?passesUpdatedSince=${Number(upd.lastUpdated) + 1000}`)).status, 204);
res = await api(`/wallet/los-portales/v1/passes/pass.test.kouzina/${joined.serial}`, { headers:auth });
assert.equal(res.status, 200); assert.ok(res.headers.get('last-modified'));

// Sellar avisa al iPhone por APNs (empuje vacío con el Pass Type ID como topic)
pushes.length = 0;
res = await post('/api/loyalty/stamp?shop=los-portales', { code:joined.serial, count:6 }, PIN);
out = await res.json(); assert.equal(out.earned, 1); assert.equal(out.card.rewardsAvailable, 1); assert.equal(out.card.stamps, 0);
await new Promise(r => setTimeout(r, 10));
assert.equal(pushes.length, 1); assert.equal(pushes[0].url, 'https://api.push.apple.com/3/device/tok1'); assert.equal(pushes[0].init.headers['apns-topic'], 'pass.test.kouzina'); assert.equal(pushes[0].init.body, '{}');

// Canje
res = await post('/api/loyalty/redeem?shop=los-portales', { code:joined.serial }, PIN);
assert.equal((await res.json()).card.rewardsRedeemed, 1);
assert.equal((await post('/api/loyalty/redeem?shop=los-portales', { code:joined.serial }, PIN)).status, 409);

// Mensaje a todos: queda en el reverso del pase y se empuja a los iPhones; máximo 3 al día
pushes.length = 0;
res = await post('/api/loyalty/broadcast?shop=los-portales', { title:'Viernes de tapas', body:'2x1 en cañas de 19 a 21 h' }, PIN);
out = await res.json(); assert.equal(res.status, 200); assert.equal(out.message.apple, 1); assert.equal(pushes.length, 1);
const pj = buildPassJson({ card:{ serial:'X', token:'t', stamps:0, stampLog:[], rewardsAvailable:0 }, cfg:room.state.loyalty, shop:'los-portales', origin:'https://kh.test', env });
assert.match(pj.storeCard.backFields[0].value, /Viernes de tapas\n2x1 en cañas/); assert.equal(pj.storeCard.backFields[0].changeMessage, '%@');
await post('/api/loyalty/broadcast?shop=los-portales', { body:'b' }, PIN); await post('/api/loyalty/broadcast?shop=los-portales', { body:'c' }, PIN);
assert.equal((await post('/api/loyalty/broadcast?shop=los-portales', { body:'d' }, PIN)).status, 429);

// Lista de clientes (solo equipo)
assert.equal((await api('/api/loyalty/members?shop=los-portales')).status, 401);
res = await api('/api/loyalty/members?shop=los-portales', { headers:PIN }); out = await res.json();
assert.equal(out.total, 1); assert.equal(out.members[0].name, joined.name); assert.equal(out.members[0].wallet.apple, true);

// Baja del dispositivo
assert.equal((await api(`${ws}/${joined.serial}`, { method:'DELETE', headers:auth })).status, 200);
assert.equal((await api(`${ws}?passesUpdatedSince=0`)).status, 204);

// Google Wallet: botón con JWT firmado y actualización del objeto
const gCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => { gCalls.push({ url:String(url), init }); if (String(url).includes('oauth2')) return Response.json({ access_token:'gtok', expires_in:3600 }); return Response.json({}); };
env.GOOGLE_WALLET_ISSUER_ID = '3388000000012345678';
env.GOOGLE_WALLET_SERVICE_ACCOUNT = JSON.stringify({ client_email:'wallet@test.iam.gserviceaccount.com', private_key:keyPem });
res = await api(`/api/loyalty/google?shop=los-portales&serial=${joined.serial}&token=${token}`);
const { saveUrl } = await res.json();
assert.match(saveUrl, /^https:\/\/pay\.google\.com\/gp\/v\/save\/[\w-]+\.[\w-]+\.[\w-]+$/);
const gPayload = JSON.parse(Buffer.from(saveUrl.split('/').pop().split('.')[1], 'base64url'));
assert.equal(gPayload.typ, 'savetowallet'); assert.equal(gPayload.payload.loyaltyObjects[0].id, `3388000000012345678.los-portales-${joined.serial.toLowerCase()}`);
assert.equal(gPayload.payload.loyaltyClasses[0].hexBackgroundColor, '#A8322A');
await post('/api/loyalty/stamp?shop=los-portales', { code:joined.serial, count:1 }, PIN);
await new Promise(r => setTimeout(r, 20));
const patch = gCalls.find(c => c.init.method === 'PATCH');
assert.ok(patch, 'se actualiza el objeto de Google'); assert.equal(JSON.parse(patch.init.body).loyaltyPoints.balance.string, '1 / 10');
globalThis.fetch = realFetch;

// Staging protegido: lo del cliente es público; sellar y avisar siguen pidiendo la contraseña
env.STAGING_PROTECTED = 'true'; env.STAGING_PASSWORD = 'secreto';
res = await api('/api/loyalty/public?shop=los-portales'); assert.equal(res.status, 200);
out = await res.json(); assert.equal(out.config.enabled, true); assert.equal(out.config.stats, undefined, 'sin estadísticas en lo público');
assert.equal((await post('/api/loyalty/join?shop=los-portales', { consent:true })).status, 200);
assert.equal((await api(`/api/loyalty/card?shop=los-portales&serial=${joined.serial}&token=${token}`)).status, 200);
assert.equal((await api(room.state.loyalty.assets.icon)).status, 200);
assert.equal((await api(`/wallet/los-portales/v1/passes/pass.test.kouzina/${joined.serial}`, { headers:auth })).status, 200);
for (const p of ['/api/loyalty/stamp?shop=los-portales', '/api/loyalty/broadcast?shop=los-portales']) assert.equal((await post(p, { code:joined.serial, body:'x' }, PIN)).status, 401, p);
assert.equal((await api('/api/loyalty/members?shop=los-portales', { headers:PIN })).status, 401);
assert.equal((await api('/api/state?shop=los-portales')).status, 401);
const page = fs.readFileSync(new URL('../public/tarjeta.html', import.meta.url), 'utf8');
for (const [, file] of page.matchAll(/(?:src|href)="(\/[^"]+)"/g)) assert.ok(isPublicLoyaltyPath(file), `la tarjeta usa ${file} y la web lo pide con contraseña`);
delete env.STAGING_PROTECTED;

fs.rmSync(tmp, { recursive:true, force:true });
console.log('loyalty ok');
