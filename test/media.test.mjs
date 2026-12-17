// node test/media.test.mjs — carta en vídeo con R2, Durable Object y fal.ai simulados.
import assert from 'node:assert/strict';
import worker, { RestaurantRoom } from '../src/worker.js';
import { mediaKeyFromPath, sanitizeMediaPatch, videoPrompt, startVideoJob, pollVideoJob, handleMedia } from '../src/media.js';

// Claves: solo las que genera el propio Worker
assert.equal(mediaKeyFromPath('/media/el-rincon/tostada/photo-abc.jpg'), 'el-rincon/tostada/photo-abc.jpg');
assert.equal(mediaKeyFromPath('/media/el-rincon/tostada/ai-req-1.mp4'), 'el-rincon/tostada/ai-req-1.mp4');
for (const bad of ['/media/../x/photo-a.jpg', '/media/el-rincon/tostada/x.jpg', '/media/el-rincon/tostada/photo-a.exe', '/media/A/b/photo-a.jpg', '/media/a/b/c/photo-a.jpg'])
  assert.equal(mediaKeyFromPath(bad), null, bad);
assert.equal(sanitizeMediaPatch({ photo:'https://evil.example/x.jpg' }), null);
assert.equal(sanitizeMediaPatch({ videoJob:{ status:'IN_QUEUE', statusUrl:'https://evil.example/s' } }).videoJob.statusUrl, undefined);
assert.deepEqual(sanitizeMediaPatch({ photo:null, videoSource:'ai' }), { photo:null, videoSource:'ai' });
assert.match(videoPrompt({ name:'Tostada con tomate', description:'Pan y aceite.' }), /Tostada con tomate.*no text/);

// R2 simulado (con Range)
class FakeR2 {
  constructor() { this.objects = new Map(); }
  async put(key, body, opts = {}) { const buf = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(await new Response(body).arrayBuffer()); this.objects.set(key, { buf, type:opts.httpMetadata?.contentType }); }
  async delete(key) { this.objects.delete(key); }
  async get(key, opts = {}) {
    const o = this.objects.get(key); if (!o) return null;
    let range; const header = opts.range?.get?.('range');
    if (header) { const [, a, b] = /bytes=(\d+)-(\d*)/.exec(header); range = { offset:+a, length:(b ? +b : o.buf.length - 1) - +a + 1 }; }
    const slice = range ? o.buf.slice(range.offset, range.offset + range.length) : o.buf;
    return { size:o.buf.length, range, httpEtag:'"e"', httpMetadata:{ contentType:o.type }, body:new Blob([slice]).stream(), arrayBuffer:async () => slice.buffer,
      writeHttpMetadata:h => h.set('content-type', o.type) };
  }
}

// Durable Object en memoria
const store = new Map();
const ctx = { id:{ toString:() => 'r1' },
  storage:{ get:async k => structuredClone(store.get(k)), put:async (k, v) => { if (typeof k === 'object') for (const [a, b] of Object.entries(k)) store.set(a, structuredClone(b)); else store.set(k, structuredClone(v)); },
    list:async () => new Map(), getAlarm:async () => null, setAlarm:async () => {} },
  blockConcurrencyWhile:fn => fn(), getWebSockets:() => [], acceptWebSocket() {} };
const room = new RestaurantRoom(ctx, {}); await room.ready;
const MEDIA = new FakeR2();
const env = { MEDIA, FAL_KEY:'test-key', RESTAURANT_ROOM:{ idFromName:x => x, get:() => room }, ASSETS:{ fetch:() => new Response('asset') } };
const api = (path, init) => worker.fetch(new Request(`https://kh.test${path}`, init), env);
const item = id => room.state.menu.flatMap(c => c.items).find(i => i.id === id);

// Subida de foto y vídeo
const jpg = new Uint8Array(2000).fill(7);
let res = await api('/api/media?shop=el-rincon&item=tostada&kind=photo', { method:'POST', headers:{ 'content-type':'image/jpeg', 'content-length':String(jpg.length) }, body:jpg });
assert.equal(res.status, 200);
const photoUrl = item('tostada').photo;
assert.match(photoUrl, /^\/media\/el-rincon\/tostada\/photo-[a-z0-9]+\.jpg$/);
res = await api('/api/media?shop=el-rincon&item=tostada&kind=photo', { method:'POST', headers:{ 'content-type':'application/pdf', 'content-length':'10' }, body:'x'.repeat(10) });
assert.equal(res.status, 415);
res = await api('/api/media?shop=el-rincon&item=tostada&kind=video', { method:'POST', headers:{ 'content-type':'video/mp4', 'content-length':String(81 * 1024 * 1024) }, body:'x' });
assert.equal(res.status, 413);
res = await api('/api/media?shop=el-rincon&item=nope&kind=photo', { method:'POST', headers:{ 'content-type':'image/jpeg', 'content-length':'3' }, body:'abc' });
assert.equal(res.status, 404);

// Servir con Range (Safari)
res = await api(photoUrl, { headers:{ range:'bytes=0-99' } });
assert.equal(res.status, 206); assert.equal(res.headers.get('content-range'), 'bytes 0-99/2000'); assert.equal((await res.arrayBuffer()).byteLength, 100);
res = await api(photoUrl); assert.equal(res.status, 200); assert.equal(res.headers.get('content-type'), 'image/jpeg');
assert.equal((await api('/media/el-rincon/tostada/photo-zzz.jpg')).status, 404);

// Una acción del cliente no puede apuntar a una URL externa
res = await api('/api/action?shop=el-rincon', { method:'POST', body:JSON.stringify({ type:'menu.media.update', itemId:'tostada', patch:{ video:'https://evil.example/v.mp4' } }) });
assert.equal(res.status, 400);

// Vídeo con IA: envío, cola, terminado y descarga a R2
const calls = [];
let falStatus = 'IN_QUEUE';
const fal = async (url, init = {}) => {
  calls.push({ url, init });
  if (url === 'https://queue.fal.run/fal-ai/kling-video/v3/turbo/standard/image-to-video') {
    const body = JSON.parse(init.body); assert.match(body.image_url, /^data:image\/jpeg;base64,/); assert.equal(init.headers.authorization, 'Key test-key');
    return Response.json({ request_id:'req-1', status_url:'https://queue.fal.run/fal-ai/kling-video/requests/req-1/status', response_url:'https://queue.fal.run/fal-ai/kling-video/requests/req-1' });
  }
  if (url.endsWith('/status')) return Response.json({ status:falStatus });
  if (url === 'https://queue.fal.run/fal-ai/kling-video/requests/req-1') return Response.json({ video:{ url:'https://v3.fal.media/files/out.mp4' } });
  if (url === 'https://v3.fal.media/files/out.mp4') return new Response(new Uint8Array(5000));
  throw new Error('URL inesperada ' + url);
};
const shopRoom = env.RESTAURANT_ROOM.get();
let out = await (await startVideoJob(new Request('https://kh.test/api/ai/video?item=tostada', { method:'POST' }), env, shopRoom, 'el-rincon', fal)).json();
assert.equal(out.job.status, 'IN_QUEUE'); assert.equal(item('tostada').videoJob.requestId, 'req-1');
// No se lanza otro mientras está en marcha
out = await (await startVideoJob(new Request('https://kh.test/api/ai/video?item=tostada', { method:'POST' }), env, shopRoom, 'el-rincon', fal)).json();
assert.equal(calls.filter(c => c.init.method === 'POST').length, 1);
falStatus = 'IN_PROGRESS';
out = await (await pollVideoJob(new Request('https://kh.test/api/ai/video/status?item=tostada'), env, shopRoom, 'el-rincon', fal)).json();
assert.equal(out.job.status, 'IN_PROGRESS');
falStatus = 'COMPLETED';
out = await (await pollVideoJob(new Request('https://kh.test/api/ai/video/status?item=tostada'), env, shopRoom, 'el-rincon', fal)).json();
assert.equal(out.job.status, 'COMPLETED');
assert.equal(item('tostada').video, '/media/el-rincon/tostada/ai-req-1.mp4'); assert.equal(item('tostada').videoSource, 'ai');
assert.equal(MEDIA.objects.get('el-rincon/tostada/ai-req-1.mp4').buf.length, 5000);

// Sin foto no hay vídeo; cupo diario
res = await startVideoJob(new Request('https://kh.test/api/ai/video?item=cafe', { method:'POST' }), env, shopRoom, 'el-rincon', fal);
assert.equal(res.status, 409);
await shopRoom.fetch(new Request('https://x/api/action', { method:'POST', body:JSON.stringify({ type:'settings.update', patch:{ aiVideoDailyLimit:1 } }) }));
res = await startVideoJob(new Request('https://kh.test/api/ai/video?item=tostada', { method:'POST' }), env, shopRoom, 'el-rincon', fal);
assert.equal(res.status, 429);

// Sin FAL_KEY: mensaje claro
res = await startVideoJob(new Request('https://kh.test/api/ai/video?item=tostada', { method:'POST' }), { ...env, FAL_KEY:undefined }, shopRoom, 'el-rincon', fal);
assert.equal(res.status, 503);

// Borrar el vídeo limpia R2
res = await handleMedia(new Request('https://kh.test/api/media?item=tostada&kind=video', { method:'DELETE' }), env, shopRoom, 'el-rincon');
assert.equal(res.status, 200); assert.equal(item('tostada').video, undefined); assert.equal(MEDIA.objects.has('el-rincon/tostada/ai-req-1.mp4'), false);

console.log('media: OK');
