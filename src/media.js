// Carta en vídeo: fotos y vídeos de cada plato guardados en R2 (binding MEDIA) y
// generación de vídeo con IA a partir de la foto (fal.ai, binding/secret FAL_KEY).
//
// Rutas (todas pasan por el Worker; ver run_worker_first en wrangler.jsonc):
//   POST   /api/media?shop=&item=&kind=photo|video   cuerpo = el archivo tal cual
//   DELETE /api/media?shop=&item=&kind=photo|video
//   POST   /api/ai/video?shop=&item=                  lanza la generación desde la foto
//   GET    /api/ai/video/status?shop=&item=           consulta y, si terminó, guarda el vídeo
//   GET    /media/<shop>/<item>/<archivo>             sirve el archivo (con Range para vídeo)

export const MEDIA_LIMITS = {
  photo: { maxBytes: 6 * 1024 * 1024, types: { 'image/jpeg':'jpg', 'image/png':'png', 'image/webp':'webp' } },
  video: { maxBytes: 80 * 1024 * 1024, types: { 'video/mp4':'mp4', 'video/webm':'webm', 'video/quicktime':'mov' } }
};
export const FAL_QUEUE = 'https://queue.fal.run/';
export const DEFAULT_VIDEO_MODEL = 'fal-ai/kling-video/v3/turbo/standard/image-to-video';
export const DEFAULT_DAILY_AI_VIDEOS = 10;
const JOB_STALE_MS = 20 * 60 * 1000;

export function slug(value, max = 80) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, max);
}

// Solo claves que nosotros mismos generamos: <shop>/<item>/<kind>-<sello>.<ext>
export function mediaKeyFromPath(pathname) {
  const match = /^\/media\/([a-z0-9-]{1,60})\/([a-z0-9-]{1,80})\/((?:photo|video|ai)-[a-z0-9-]{1,80}\.(?:jpg|png|webp|mp4|webm|mov))$/.exec(pathname);
  return match ? `${match[1]}/${match[2]}/${match[3]}` : null;
}
export function mediaUrl(key) { return `/media/${key}`; }
export function keyFromMediaUrl(url) { return typeof url === 'string' ? mediaKeyFromPath(url) : null; }

export function videoPrompt(item) {
  const name = String(item?.name || 'el plato').slice(0, 120);
  const description = String(item?.description || '').slice(0, 300);
  return [
    `Appetizing close-up food video of "${name}"${description ? ` (${description})` : ''}, served in a restaurant.`,
    'Keep the plate, the ingredients and the presentation exactly as in the photo; do not add or remove food.',
    'Slow, smooth camera push-in with a slight orbit, gentle steam or glistening sauce where it makes sense,',
    'soft natural light, shallow depth of field, realistic, no people, no hands, no text, no logos.'
  ].join(' ');
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store' } });
}

async function roomState(room) {
  const res = await room.fetch(new Request('https://room/api/state'));
  return (await res.json()).state;
}
async function roomAction(room, action) {
  const res = await room.fetch(new Request('https://room/api/action', { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify(action) }));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Acción rechazada (${res.status})`), { status: res.status });
  return data.state;
}
export function findItem(state, itemId) {
  for (const cat of state?.menu || []) { const found = (cat.items || []).find(item => item.id === itemId); if (found) return found; }
  return null;
}

// GET /media/... · R2 resuelve Range e If-None-Match; Safari necesita 206 para reproducir vídeo.
export async function serveMedia(request, env) {
  if (!env.MEDIA) return new Response('Almacenamiento de medios no configurado', { status: 503 });
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  const key = mediaKeyFromPath(new URL(request.url).pathname);
  if (!key) return new Response('Not found', { status: 404 });
  const object = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  if (!object) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'public, max-age=31536000, immutable');
  // Públicas: la tarjeta de fidelidad las pinta en un canvas desde el servidor del local (otro origen).
  headers.set('access-control-allow-origin', '*');
  headers.set('x-content-type-options', 'nosniff');
  if (!('body' in object) || !object.body) return new Response(null, { status: 304, headers });
  if (object.range && request.headers.has('range')) {
    const offset = object.range.offset ?? (object.size - object.range.suffix);
    const length = object.range.length ?? (object.size - offset);
    headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set('content-length', String(length));
    return new Response(request.method === 'HEAD' ? null : object.body, { status: 206, headers });
  }
  headers.set('content-length', String(object.size));
  return new Response(request.method === 'HEAD' ? null : object.body, { headers });
}

// POST/DELETE /api/media
export async function handleMedia(request, env, room, shop) {
  if (!env.MEDIA) return json({ error:'Falta el almacenamiento de medios (binding R2 MEDIA). Ver README.' }, 503);
  const url = new URL(request.url);
  const itemId = slug(url.searchParams.get('item'));
  const kind = url.searchParams.get('kind');
  if (!itemId || !MEDIA_LIMITS[kind]) return json({ error:'Parámetros no válidos' }, 400);
  const state = await roomState(room);
  const item = findItem(state, itemId);
  if (!item) return json({ error:'Producto no encontrado' }, 404);
  const previousKey = keyFromMediaUrl(item[kind]);

  if (request.method === 'DELETE') {
    const patch = { [kind]: null };
    if (kind === 'video') patch.videoSource = null;
    const next = await roomAction(room, { type:'menu.media.update', itemId, patch });
    if (previousKey) await env.MEDIA.delete(previousKey).catch(() => {});
    return json({ state: next });
  }
  if (request.method !== 'POST') return json({ error:'Method not allowed' }, 405);

  const contentType = String(request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = MEDIA_LIMITS[kind].types[contentType];
  if (!ext) return json({ error: kind === 'photo' ? 'Formato de foto no admitido (JPG, PNG o WebP).' : 'Formato de vídeo no admitido (MP4 recomendado, también WebM o MOV).' }, 415);
  const length = Number(request.headers.get('content-length') || 0);
  if (!length) return json({ error:'Archivo vacío o sin tamaño' }, 411);
  if (length > MEDIA_LIMITS[kind].maxBytes) return json({ error:`El archivo supera ${Math.round(MEDIA_LIMITS[kind].maxBytes / 1048576)} MB.` }, 413);

  const key = `${shop}/${itemId}/${kind}-${Date.now().toString(36)}.${ext}`;
  await env.MEDIA.put(key, request.body, { httpMetadata: { contentType } });
  const patch = { [kind]: mediaUrl(key) };
  if (kind === 'video') patch.videoSource = 'upload';
  let next;
  try { next = await roomAction(room, { type:'menu.media.update', itemId, patch }); }
  catch (error) { await env.MEDIA.delete(key).catch(() => {}); return json({ error: error.message }, error.status || 500); }
  if (previousKey && previousKey !== key) await env.MEDIA.delete(previousKey).catch(() => {});
  return json({ state: next, url: mediaUrl(key) });
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
const isFalQueueUrl = value => typeof value === 'string' && value.startsWith(FAL_QUEUE);

// POST /api/ai/video
export async function startVideoJob(request, env, room, shop, fetcher = fetch) {
  if (!env.FAL_KEY) return json({ error:'La generación de vídeo con IA no está configurada (secreto FAL_KEY). Ver README.' }, 503);
  if (!env.MEDIA) return json({ error:'Falta el almacenamiento de medios (binding R2 MEDIA).' }, 503);
  const itemId = slug(new URL(request.url).searchParams.get('item'));
  const state = await roomState(room);
  const item = findItem(state, itemId);
  if (!item) return json({ error:'Producto no encontrado' }, 404);
  const job = item.videoJob;
  if (job && ['IN_QUEUE', 'IN_PROGRESS'].includes(job.status) && Date.now() - Number(job.startedAt || 0) < JOB_STALE_MS) return json({ job, state });
  const photoKey = keyFromMediaUrl(item.photo);
  if (!photoKey) return json({ error:'Sube primero una foto del plato.' }, 409);
  const photo = await env.MEDIA.get(photoKey);
  if (!photo) return json({ error:'No se encontró la foto guardada. Vuelve a subirla.' }, 409);
  const photoType = photo.httpMetadata?.contentType || 'image/jpeg';
  if (!['image/jpeg', 'image/png'].includes(photoType)) return json({ error:'Para generar el vídeo la foto debe ser JPG o PNG. Vuelve a subirla desde la app (se convierte sola a JPG).' }, 415);

  // Cupo diario por restaurante: se reserva antes de llamar a un servicio de pago.
  try { await roomAction(room, { type:'ai.video.reserve', itemId }); }
  catch (error) { return json({ error: error.message }, 429); }

  const model = env.FAL_VIDEO_MODEL || DEFAULT_VIDEO_MODEL;
  const imageUrl = `data:${photoType};base64,${toBase64(await photo.arrayBuffer())}`;
  const submit = await fetcher(FAL_QUEUE + model, {
    method:'POST',
    headers:{ authorization:`Key ${env.FAL_KEY}`, 'content-type':'application/json' },
    body:JSON.stringify({ prompt: videoPrompt(item), image_url: imageUrl, duration: String(env.FAL_VIDEO_SECONDS || '5') })
  });
  const out = await submit.json().catch(() => ({}));
  if (!submit.ok || !out.request_id || !isFalQueueUrl(out.status_url) || !isFalQueueUrl(out.response_url)) {
    const failed = { status:'FAILED', error:`El servicio de vídeo respondió ${submit.status}: ${String(out.detail || out.error || '').slice(0, 200)}`, startedAt: Date.now() };
    const next = await roomAction(room, { type:'menu.media.update', itemId, patch:{ videoJob: failed } });
    return json({ job: failed, state: next }, 502);
  }
  const newJob = { status:'IN_QUEUE', requestId:String(out.request_id), statusUrl:out.status_url, responseUrl:out.response_url, model, startedAt: Date.now() };
  const next = await roomAction(room, { type:'menu.media.update', itemId, patch:{ videoJob: newJob } });
  return json({ job: newJob, state: next }, 202);
}

// GET /api/ai/video/status
export async function pollVideoJob(request, env, room, shop, fetcher = fetch) {
  const itemId = slug(new URL(request.url).searchParams.get('item'));
  const state = await roomState(room);
  const item = findItem(state, itemId);
  if (!item) return json({ error:'Producto no encontrado' }, 404);
  const job = item.videoJob;
  if (!job) return json({ job:null, state });
  if (!['IN_QUEUE', 'IN_PROGRESS'].includes(job.status)) return json({ job, state });
  if (!env.FAL_KEY || !env.MEDIA) return json({ error:'Generación de vídeo no configurada' }, 503);
  if (!isFalQueueUrl(job.statusUrl) || !isFalQueueUrl(job.responseUrl)) return json({ error:'Trabajo no válido' }, 400);
  const auth = { authorization:`Key ${env.FAL_KEY}` };
  const fail = async message => {
    const failed = { ...job, status:'FAILED', error:String(message).slice(0, 300), finishedAt: Date.now() };
    return json({ job: failed, state: await roomAction(room, { type:'menu.media.update', itemId, patch:{ videoJob: failed } }) });
  };

  if (Date.now() - Number(job.startedAt || 0) > JOB_STALE_MS) return fail('La generación tardó demasiado. Inténtalo de nuevo.');
  const statusRes = await fetcher(job.statusUrl, { headers: auth });
  const status = await statusRes.json().catch(() => ({}));
  if (!statusRes.ok) return json({ job, state, warning:`Estado no disponible (${statusRes.status})` });
  if (status.status !== 'COMPLETED') {
    if (status.status && status.status !== job.status) {
      const updated = { ...job, status: status.status };
      return json({ job: updated, state: await roomAction(room, { type:'menu.media.update', itemId, patch:{ videoJob: updated } }) });
    }
    return json({ job, state });
  }
  if (status.error) return fail(status.error);
  const resultRes = await fetcher(job.responseUrl, { headers: auth });
  const result = await resultRes.json().catch(() => ({}));
  const videoUrl = result?.video?.url;
  if (!resultRes.ok || typeof videoUrl !== 'string' || !videoUrl.startsWith('https://')) return fail(result?.detail || 'El servicio no devolvió ningún vídeo.');
  const videoRes = await fetcher(videoUrl);
  if (!videoRes.ok || !videoRes.body) return fail(`No se pudo descargar el vídeo (${videoRes.status}).`);
  const key = `${shop}/${itemId}/ai-${slug(job.requestId, 60) || Date.now().toString(36)}.mp4`;
  await env.MEDIA.put(key, await videoRes.arrayBuffer(), { httpMetadata:{ contentType:'video/mp4' } });
  const previousKey = keyFromMediaUrl(item.video);
  const done = { status:'COMPLETED', requestId: job.requestId, model: job.model, startedAt: job.startedAt, finishedAt: Date.now() };
  const next = await roomAction(room, { type:'menu.media.update', itemId, patch:{ video: mediaUrl(key), videoSource:'ai', videoJob: done } });
  if (previousKey && previousKey !== key) await env.MEDIA.delete(previousKey).catch(() => {});
  return json({ job: done, state: next });
}

// Validación compartida del parche de medios (la usa el Durable Object).
export function sanitizeMediaPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const out = {};
  for (const field of ['photo', 'video']) {
    if (!(field in patch)) continue;
    if (patch[field] === null) out[field] = null;
    else if (keyFromMediaUrl(patch[field])) out[field] = patch[field];
    else return null;
  }
  if ('videoSource' in patch) out.videoSource = ['upload', 'ai'].includes(patch.videoSource) ? patch.videoSource : null;
  if ('videoJob' in patch) {
    const job = patch.videoJob;
    if (job === null) out.videoJob = null;
    else if (job && typeof job === 'object' && ['IN_QUEUE', 'IN_PROGRESS', 'COMPLETED', 'FAILED'].includes(job.status)) {
      out.videoJob = { status: job.status, startedAt: Number(job.startedAt) || Date.now() };
      if (job.requestId) out.videoJob.requestId = String(job.requestId).slice(0, 100);
      if (job.model) out.videoJob.model = String(job.model).slice(0, 120);
      if (isFalQueueUrl(job.statusUrl)) out.videoJob.statusUrl = job.statusUrl.slice(0, 400);
      if (isFalQueueUrl(job.responseUrl)) out.videoJob.responseUrl = job.responseUrl.slice(0, 400);
      if (job.error) out.videoJob.error = String(job.error).slice(0, 300);
      if (job.finishedAt) out.videoJob.finishedAt = Number(job.finishedAt) || Date.now();
    } else return null;
  }
  return Object.keys(out).length ? out : null;
}
