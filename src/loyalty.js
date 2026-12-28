// Tarjeta de fidelidad (tipo «10 cafés») en Apple Wallet y Google Wallet, sin app propia.
//
// Apple Wallet: pase .pkpass (storeCard) firmado aquí mismo (CMS/PKCS#7 con WebCrypto) y
// servicio web de actualización (/wallet/<shop>/v1/...). Cada cambio (sello, premio, mensaje)
// se avisa por APNs con el certificado del Pass Type ID (binding mTLS APNS_CERT) y el iPhone
// descarga el pase nuevo; el campo cambiado con changeMessage sale como notificación.
// Google Wallet: LoyaltyClass/LoyaltyObject por la API REST con una cuenta de servicio; el
// botón «Añadir a Google Wallet» es un JWT firmado. Los mensajes van con addMessage
// TEXT_AND_NOTIFY (máximo 3 avisos por pase y 24 h, límite de Google).
//
// Las tarjetas son anónimas (sin nombre, teléfono ni email: «Cliente K7M2»). Sus sellos y tokens de los dispositivos se guardan en el
// se guardan en el almacenamiento del Durable Object con prefijo loy:, nunca en el estado que se
// difunde a las pantallas. En el estado solo va la configuración del programa y contadores.

const enc = new TextEncoder();
const PASS_FORMAT_VERSION = 1;
export const DEFAULT_LOYALTY = Object.freeze({
  enabled: false,
  programName: 'Tarjeta de fidelidad',
  businessName: '',
  stampsRequired: 10,
  reward: 'Un café gratis',
  stampLabel: 'Sellos',
  terms: 'Un sello por consumición. Al completar la tarjeta, el premio se canjea en el local. No acumulable a otras ofertas.',
  colors: { background: '#A8322A', foreground: '#FBF3E4', label: '#F2D7A6' },
  assets: {},
  stats: { members: 0, stamps: 0, rewards: 0, redeemed: 0 },
  messages: [],
  version: 0
});

// ───────────────────────── utilidades ─────────────────────────
function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
}
const clampInt = (v, min, max, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const HEX = /^#[0-9a-f]{6}$/i;
export function hexToRgb(hex) {
  const h = HEX.test(hex) ? hex.slice(1) : '000000';
  return `rgb(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)})`;
}
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newCode(len = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map(b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
export function normalizeCode(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16); }
function b64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); }
function b64url(input) { const bytes = typeof input === 'string' ? enc.encode(input) : input; return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function concat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0); const out = new Uint8Array(total); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
async function sha(alg, data) { return new Uint8Array(await crypto.subtle.digest(alg, data)); }
const hexOf = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
export function pemToDer(pem) {
  const body = String(pem || '').replace(/-----(BEGIN|END)[^-]+-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '');
  const bin = atob(body); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out;
}
function timingSafeEqual(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

// Configuración pública del programa (va en state.loyalty).
export function sanitizeLoyaltyConfig(input, previous = DEFAULT_LOYALTY) {
  const prev = { ...structuredClone(DEFAULT_LOYALTY), ...(previous || {}) };
  const src = input || {};
  const colors = { ...prev.colors };
  for (const k of ['background', 'foreground', 'label']) if (HEX.test(src.colors?.[k] || '')) colors[k] = src.colors[k].toUpperCase();
  return {
    ...prev,
    enabled: src.enabled === undefined ? prev.enabled : Boolean(src.enabled),
    programName: cleanText(src.programName ?? prev.programName, 40) || DEFAULT_LOYALTY.programName,
    businessName: cleanText(src.businessName ?? prev.businessName, 40),
    stampsRequired: clampInt(src.stampsRequired ?? prev.stampsRequired, 3, 20, 10),
    reward: cleanText(src.reward ?? prev.reward, 60) || DEFAULT_LOYALTY.reward,
    stampLabel: cleanText(src.stampLabel ?? prev.stampLabel, 20) || 'Sellos',
    terms: cleanText(src.terms ?? prev.terms, 600),
    colors,
    version: Number(prev.version || 0) + 1
  };
}

// ───────────────────────── ZIP (sin compresión) ─────────────────────────
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export function zipStore(files) {
  const locals = []; const centrals = []; let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = enc.encode(name); const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length); const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true); lv.setUint16(12, 0x21, true); lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true); local.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length); const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true); cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, offset, true); central.set(nameBytes, 46);
    locals.push(local, data); centrals.push(central); offset += local.length + data.length;
  }
  const cdir = concat(...centrals); const end = new Uint8Array(22); const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, cdir.length, true); ev.setUint32(16, offset, true);
  return concat(...locals, cdir, end);
}

// ───────────────────────── ASN.1 DER y firma CMS ─────────────────────────
function derLen(n) { if (n < 0x80) return Uint8Array.of(n); const b = []; while (n > 0) { b.unshift(n & 0xff); n >>>= 8; } return Uint8Array.of(0x80 | b.length, ...b); }
const tlv = (tag, ...parts) => { const body = concat(...parts); return concat(Uint8Array.of(tag), derLen(body.length), body); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
function oid(dotted) {
  const parts = dotted.split('.').map(Number); const out = [40 * parts[0] + parts[1]];
  for (const p of parts.slice(2)) { const stack = [p & 0x7f]; let v = p >>> 7; while (v > 0) { stack.unshift(0x80 | (v & 0x7f)); v >>>= 7; } out.push(...stack); }
  return tlv(0x06, Uint8Array.from(out));
}
const NULL = Uint8Array.of(0x05, 0x00);
const OID = { data: '1.2.840.113549.1.7.1', signedData: '1.2.840.113549.1.7.2', contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4', signingTime: '1.2.840.113549.1.9.5', sha256: '2.16.840.1.101.3.4.2.1', rsa: '1.2.840.113549.1.1.1' };
export function readTlv(buf, off) {
  const tag = buf[off]; let len = buf[off + 1]; let hdr = 2;
  if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + buf[off + 2 + i]; hdr += n; }
  return { tag, start: off, contentStart: off + hdr, end: off + hdr + len };
}
// Emisor y número de serie del certificado (IssuerAndSerialNumber del firmante).
export function certIssuerAndSerial(der) {
  const cert = readTlv(der, 0); const tbs = readTlv(der, cert.contentStart);
  let p = tbs.contentStart; let el = readTlv(der, p);
  if (el.tag === 0xa0) { p = el.end; el = readTlv(der, p); } // versión
  const serial = der.slice(el.start, el.end); p = el.end;
  el = readTlv(der, p); p = el.end; // algoritmo de firma
  el = readTlv(der, p); const issuer = der.slice(el.start, el.end);
  return { issuer, serial };
}
function utcTime(date) {
  const p = n => String(n).padStart(2, '0');
  const s = `${p(date.getUTCFullYear() % 100)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  return tlv(0x17, enc.encode(s));
}
function compareBytes(a, b) { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]; return a.length - b.length; }
export async function importRsaKey(pem, usage = 'sign') {
  const der = pemToDer(pem);
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [usage]);
}
// Firma separada (detached) PKCS#7 de manifest.json, como «openssl smime -sign -binary -outform DER».
export async function cmsSignDetached(content, { certPem, keyPem, chainPems = [], now = new Date() }) {
  const certDer = pemToDer(certPem); const chain = chainPems.filter(Boolean).map(pemToDer);
  const { issuer, serial } = certIssuerAndSerial(certDer);
  const digest = await sha('SHA-256', content);
  const attrs = [
    seq(oid(OID.contentType), set(oid(OID.data))),
    seq(oid(OID.signingTime), set(utcTime(now))),
    seq(oid(OID.messageDigest), set(tlv(0x04, digest)))
  ].sort(compareBytes);
  const signedAttrsSet = set(...attrs);
  const key = await importRsaKey(keyPem);
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, signedAttrsSet));
  const signedAttrsImplicit = concat(Uint8Array.of(0xa0), signedAttrsSet.slice(1));
  const algSha = seq(oid(OID.sha256), NULL);
  const signerInfo = seq(tlv(0x02, Uint8Array.of(1)), seq(issuer, serial), algSha, signedAttrsImplicit, seq(oid(OID.rsa), NULL), tlv(0x04, signature));
  const signedData = seq(tlv(0x02, Uint8Array.of(1)), set(algSha), seq(oid(OID.data)), tlv(0xa0, certDer, ...chain), set(signerInfo));
  return seq(oid(OID.signedData), tlv(0xa0, signedData));
}

// ───────────────────────── configuración de Wallet ─────────────────────────
export function walletStatus(env = {}) {
  const apple = Boolean(env.APPLE_PASS_TYPE_ID && env.APPLE_TEAM_ID && env.APPLE_PASS_CERT && env.APPLE_PASS_KEY && env.APPLE_WWDR_CERT);
  let google = false;
  try { const sa = JSON.parse(env.GOOGLE_WALLET_SERVICE_ACCOUNT || 'null'); google = Boolean(env.GOOGLE_WALLET_ISSUER_ID && sa?.client_email && sa?.private_key); } catch (_) {}
  return { apple, applePush: apple && Boolean(env.APNS_CERT?.fetch), google };
}

// ───────────────────────── Apple Wallet: pass.json y .pkpass ─────────────────────────
export function stampText(card, cfg) { return `${card.stamps} / ${cfg.stampsRequired}`; }
export function buildPassJson({ card, cfg, shop, origin, env }) {
  const remaining = Math.max(0, cfg.stampsRequired - card.stamps);
  const lastMsg = cfg.messages?.[0];
  const pass = {
    formatVersion: PASS_FORMAT_VERSION,
    passTypeIdentifier: env.APPLE_PASS_TYPE_ID,
    teamIdentifier: env.APPLE_TEAM_ID,
    serialNumber: card.serial,
    authenticationToken: card.token,
    webServiceURL: `${origin}/wallet/${shop}/`,
    organizationName: cfg.businessName || cfg.programName,
    description: `${cfg.programName} · ${cfg.businessName || shop}`,
    logoText: cfg.businessName || cfg.programName,
    backgroundColor: hexToRgb(cfg.colors.background),
    foregroundColor: hexToRgb(cfg.colors.foreground),
    labelColor: hexToRgb(cfg.colors.label),
    sharingProhibited: true,
    barcodes: [{ format: 'PKBarcodeFormatQR', message: card.serial, messageEncoding: 'iso-8859-1', altText: card.serial }],
    storeCard: {
      headerFields: [{ key: 'stamps', label: cfg.stampLabel.toUpperCase(), value: stampText(card, cfg), changeMessage: '¡Nuevo sello! Llevas %@' }],
      secondaryFields: [
        { key: 'reward', label: 'PREMIO', value: card.rewardsAvailable > 0 ? `${card.rewardsAvailable} × ${cfg.reward}` : cfg.reward, changeMessage: '🎉 Tienes premio: %@' },
        { key: 'remaining', label: 'TE FALTAN', value: card.rewardsAvailable > 0 ? '¡Canjéalo!' : String(remaining), textAlignment: 'PKTextAlignmentRight' }
      ],
      auxiliaryFields: [{ key: 'member', label: 'CLIENTE', value: card.name || 'Cliente' }],
      backFields: [
        { key: 'news', label: 'Novedades', value: lastMsg ? `${lastMsg.title ? lastMsg.title + '\n' : ''}${lastMsg.body}` : 'Aquí verás nuestras ofertas y novedades.', changeMessage: '%@' },
        { key: 'stamplog', label: 'Tus sellos (fecha y hora)', value: stampLines(card) },
        { key: 'how', label: 'Cómo funciona', value: `Enseña esta tarjeta al pagar. Con ${cfg.stampsRequired} ${cfg.stampLabel.toLowerCase()} consigues: ${cfg.reward}.` },
        { key: 'terms', label: 'Condiciones', value: cfg.terms || '—' },
        { key: 'code', label: 'Código de tarjeta', value: card.serial }
      ]
    }
  };
  return pass;
}
async function r2Bytes(env, url) {
  const m = /^\/media\/(.+)$/.exec(String(url || ''));
  if (!m || !env.MEDIA) return null;
  const obj = await env.MEDIA.get(m[1]);
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}
export async function buildPkpass({ card, cfg, shop, origin, env }) {
  const files = [];
  files.push({ name: 'pass.json', data: enc.encode(JSON.stringify(buildPassJson({ card, cfg, shop, origin, env }))) });
  const icon = await r2Bytes(env, cfg.assets?.icon);
  if (!icon) throw Object.assign(new Error('Falta el icono de la tarjeta: sube el logo en Marketing.'), { status: 409 });
  const logo = await r2Bytes(env, cfg.assets?.logo);
  const stripIndex = Math.min(card.stamps, cfg.stampsRequired);
  const strip = await r2Bytes(env, card.rewardsAvailable > 0 ? (cfg.assets?.strips?.[cfg.stampsRequired] || cfg.assets?.strips?.[stripIndex]) : cfg.assets?.strips?.[stripIndex]);
  // Imágenes a @3x; Wallet las escala. Se repiten como base y @2x para cumplir el formato.
  for (const [base, bytes] of [['icon', icon], ['logo', logo], ['strip', strip]]) {
    if (!bytes) continue;
    for (const suffix of ['', '@2x', '@3x']) files.push({ name: `${base}${suffix}.png`, data: bytes });
  }
  const manifest = {};
  for (const f of files) manifest[f.name] = hexOf(await sha('SHA-1', f.data));
  const manifestBytes = enc.encode(JSON.stringify(manifest));
  const signature = await cmsSignDetached(manifestBytes, { certPem: env.APPLE_PASS_CERT, keyPem: env.APPLE_PASS_KEY, chainPems: [env.APPLE_WWDR_CERT] });
  files.push({ name: 'manifest.json', data: manifestBytes }, { name: 'signature', data: signature });
  return zipStore(files);
}

// APNs: notificación vacía al dispositivo; el iPhone pide el pase actualizado.
export async function pushApple(env, pushToken) {
  if (!env.APNS_CERT?.fetch || !pushToken) return { ok: false, skipped: true };
  try {
    const res = await env.APNS_CERT.fetch(`https://api.push.apple.com/3/device/${encodeURIComponent(pushToken)}`, {
      method: 'POST', headers: { 'apns-topic': env.APPLE_PASS_TYPE_ID, 'apns-push-type': 'background', 'apns-priority': '5', 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000)
    });
    const reason = res.ok ? '' : (await res.json().catch(() => ({}))).reason || String(res.status);
    return { ok: res.ok, status: res.status, reason, invalid: res.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered' };
  } catch (e) { return { ok: false, reason: e.message }; }
}

// ───────────────────────── Google Wallet ─────────────────────────
function googleSa(env) { try { return JSON.parse(env.GOOGLE_WALLET_SERVICE_ACCOUNT || 'null'); } catch (_) { return null; } }
export async function signJwt(payload, privateKeyPem, header = { alg: 'RS256', typ: 'JWT' }) {
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = await importRsaKey(privateKeyPem);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(data)));
  return `${data}.${b64url(sig)}`;
}
const gIssuer = env => String(env.GOOGLE_WALLET_ISSUER_ID || "").replace(/\D/g, "");
const gClassId = (env, shop) => `${gIssuer(env)}.kouzina-${shop}`;
const gObjectId = (env, shop, serial) => `${gIssuer(env)}.${shop}-${serial.toLowerCase()}`;
const absolute = (origin, url) => (url ? (String(url).startsWith('http') ? url : origin + url) : null);
export function googleClass({ cfg, shop, origin, env }) {
  // Google exige siempre un logo: si el local aún no ha generado sus imágenes, el de la app.
  const logo = absolute(origin, cfg.assets?.icon || cfg.assets?.logo || '/assets/icon-512.png');
  return {
    id: gClassId(env, shop),
    issuerName: (cfg.businessName || cfg.programName).slice(0, 20),
    programName: cfg.programName,
    hexBackgroundColor: cfg.colors.background,
    reviewStatus: 'UNDER_REVIEW',
    countryCode: 'ES',
    multipleDevicesAndHoldersAllowedStatus: 'ONE_USER_ALL_DEVICES',
    ...(logo ? { programLogo: { sourceUri: { uri: logo }, contentDescription: { defaultValue: { language: 'es-ES', value: cfg.businessName || cfg.programName } } } } : {}),
    textModulesData: [{ id: 'terms', header: 'Condiciones', body: cfg.terms || '—' }]
  };
}
export function googleObject({ card, cfg, shop, origin, env }) {
  const strip = absolute(origin, card.rewardsAvailable > 0 ? cfg.assets?.strips?.[cfg.stampsRequired] : cfg.assets?.strips?.[Math.min(card.stamps, cfg.stampsRequired)]);
  return {
    id: gObjectId(env, shop, card.serial),
    classId: gClassId(env, shop),
    state: 'ACTIVE',
    accountId: card.serial,
    accountName: card.name || 'Cliente',
    loyaltyPoints: { label: cfg.stampLabel, balance: { string: stampText(card, cfg) } },
    secondaryLoyaltyPoints: { label: 'Premios', balance: { int: card.rewardsAvailable } },
    barcode: { type: 'QR_CODE', value: card.serial, alternateText: card.serial },
    ...(strip ? { heroImage: { sourceUri: { uri: strip }, contentDescription: { defaultValue: { language: 'es-ES', value: `${stampText(card, cfg)} ${cfg.stampLabel}` } } } } : {}),
    textModulesData: [{ id: 'reward', header: 'Premio', body: `Con ${cfg.stampsRequired} ${cfg.stampLabel.toLowerCase()}: ${cfg.reward}` }, { id: 'stamplog', header: 'Tus sellos (fecha y hora)', body: stampLines(card) }]
  };
}
export async function googleSaveUrl({ card, cfg, shop, origin, env }) {
  const sa = googleSa(env);
  const jwt = await signJwt({ iss: sa.client_email, aud: 'google', typ: 'savetowallet', iat: Math.floor(Date.now() / 1000), origins: [origin], payload: { loyaltyClasses: [googleClass({ cfg, shop, origin, env })], loyaltyObjects: [googleObject({ card, cfg, shop, origin, env })] } }, sa.private_key);
  return `https://pay.google.com/gp/v/save/${jwt}`;
}
let googleTokenCache = null;
async function googleToken(env) {
  if (googleTokenCache && googleTokenCache.exp > Date.now() + 60000) return googleTokenCache.token;
  const sa = googleSa(env); const now = Math.floor(Date.now() / 1000);
  const assertion = await signJwt({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/wallet_object.issuer', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }, sa.private_key);
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${assertion}` });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Google OAuth: ${data.error_description || data.error || res.status}`);
  googleTokenCache = { token: data.access_token, exp: Date.now() + Number(data.expires_in || 3600) * 1000 };
  return googleTokenCache.token;
}
const G_API = 'https://walletobjects.googleapis.com/walletobjects/v1';
async function googleCall(env, method, path, body) {
  const token = await googleToken(env);
  const res = await fetch(`${G_API}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
export async function googleUpdateObject(env, args, notify = false) {
  const obj = googleObject(args);
  const body = { loyaltyPoints: obj.loyaltyPoints, textModulesData: obj.textModulesData, secondaryLoyaltyPoints: obj.secondaryLoyaltyPoints, accountName: obj.accountName, ...(obj.heroImage ? { heroImage: obj.heroImage } : {}), ...(notify ? { notifyPreference: 'notifyOnUpdate' } : {}) };
  const r = await googleCall(env, 'PATCH', `/loyaltyObject/${encodeURIComponent(obj.id)}`, body);
  return r.status === 404 ? { ok: true, notSaved: true } : r; // el cliente aún no la añadió a Google Wallet
}
export async function googleSyncClass(env, args) {
  const cls = googleClass(args);
  const r = await googleCall(env, 'PATCH', `/loyaltyClass/${encodeURIComponent(cls.id)}`, cls);
  if (r.status === 404) return googleCall(env, 'POST', '/loyaltyClass', cls);
  return r;
}
export async function googleBroadcast(env, { shop, title, body, id }) {
  return googleCall(env, 'POST', `/loyaltyClass/${encodeURIComponent(gClassId(env, shop))}/addMessage`, {
    message: { id, header: title || 'Novedades', body, messageType: 'TEXT_AND_NOTIFY', displayInterval: { start: { date: new Date().toISOString() }, end: { date: new Date(Date.now() + 30 * 86400000).toISOString() } } }
  });
}

// ───────────────────────── lógica de sellos ─────────────────────────
// Cada sello guarda su fecha y hora (stampLog del ciclo en curso). Al completar la tarjeta, el
// ciclo pasa a cycles con sus sellos y empieza uno nuevo con los que sobren.
export function applyStamps(card, count, stampsRequired, now = Date.now()) {
  const n = clampInt(count, 1, 20, 1);
  let log = [...(card.stampLog || [])];
  const cycles = [...(card.cycles || [])];
  for (let i = 0; i < n; i++) log.push(now);
  let earned = 0;
  while (log.length >= stampsRequired) { cycles.unshift({ completedAt: now, stamps: log.slice(0, stampsRequired) }); log = log.slice(stampsRequired); earned++; }
  return { ...card, stamps: log.length, stampLog: log, cycles: cycles.slice(0, 10), rewardsAvailable: card.rewardsAvailable + earned, totalStamps: (card.totalStamps || 0) + n, earned };
}
const fmtDate = at => new Date(at).toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
export function stampLines(card) {
  const log = card.stampLog || [];
  if (!log.length) return card.rewardsAvailable > 0 ? 'Tarjeta completa. ¡Canjea tu premio!' : 'Todavía no tienes sellos.';
  return log.map((at, i) => `Sello ${i + 1} · ${fmtDate(at)}`).join('\n');
}
export function publicCard(card, cfg) {
  return { serial: card.serial, name: card.name, stamps: card.stamps, stampsRequired: cfg.stampsRequired, rewardsAvailable: card.rewardsAvailable, rewardsRedeemed: card.rewardsRedeemed || 0, stampLog: card.stampLog || [], lastCycle: card.cycles?.[0] || null, createdAt: card.createdAt, updatedAt: card.updatedAt, wallet: { apple: Object.keys(card.devices || {}).length > 0, google: Boolean(card.googleSaved) } };
}

// Rutas que usan los clientes y Apple/Google sin contraseña (también en staging): la página
// /tarjeta, el alta, su propia tarjeta (con su token), el pase, el servicio web de Apple Wallet y
// las imágenes. Sellar, canjear, la lista y los avisos siguen detrás de la protección y del PIN.
export const PUBLIC_LOYALTY_API = new Set(['/api/loyalty/public', '/api/loyalty/join', '/api/loyalty/card', '/api/loyalty/pkpass', '/api/loyalty/google']);
const PUBLIC_LOYALTY_PAGE = new Set(['/tarjeta', '/tarjeta.html', '/qr.js', '/loyalty.js', '/styles.css', '/assets/favicon.svg', '/assets/icon-192.png', '/assets/icon-512.png', '/brand/los-portales/emblema.png', '/brand/los-portales/logo.jpg']);
export function isPublicLoyaltyPath(pathname) {
  return PUBLIC_LOYALTY_API.has(pathname) || PUBLIC_LOYALTY_PAGE.has(pathname) || pathname.startsWith('/wallet/') || pathname.startsWith('/media/');
}

// ───────────────────────── rutas (se llaman desde el Durable Object) ─────────────────────────
// room: instancia de RestaurantRoom (state, ctx.storage, env, broadcast()).
export async function handleLoyalty(room, request, url, shop) {
  const env = room.env || {};
  const storage = room.ctx.storage;
  const cfg = () => ({ ...structuredClone(DEFAULT_LOYALTY), ...(room.state.loyalty || {}) });
  const origin = env.PUBLIC_ORIGIN || url.origin;
  const getCard = async serial => (serial ? (await storage.get(`loy:card:${normalizeCode(serial)}`)) || null : null);
  const saveState = async () => { await storage.put('state', room.state); room.broadcast(); };
  const bumpStats = patch => { const c = cfg(); c.stats = { ...c.stats }; for (const [k, v] of Object.entries(patch)) c.stats[k] = Number(c.stats[k] || 0) + v; room.state.loyalty = c; };
  const staffOk = async () => {
    const pin = await storage.get('loy:pin');
    if (!pin) return true;
    const given = request.headers.get('x-loyalty-pin') || '';
    return timingSafeEqual(hexOf(await sha('SHA-256', enc.encode(`${shop}:${given}`))), pin);
  };
  // Tras cualquier cambio de una tarjeta: aviso a sus iPhones y actualización en Google.
  const propagate = (card, { notifyGoogle = false } = {}) => {
    const status = walletStatus(env);
    const work = (async () => {
      if (status.applePush) {
        for (const [dev, token] of Object.entries(card.devices || {})) {
          const r = await pushApple(env, token);
          if (r.invalid) { const fresh = await getCard(card.serial); if (fresh?.devices) { delete fresh.devices[dev]; await storage.put(`loy:card:${card.serial}`, fresh); } }
        }
      }
      if (status.google && card.googleSaved) await googleUpdateObject(env, { card, cfg: cfg(), shop, origin, env }, notifyGoogle).catch(() => {});
    })();
    room.ctx.waitUntil?.(work);
    return work;
  };

  // ── servicio web de Apple Wallet: /wallet/<shop>/v1/... ──
  if (url.pathname.startsWith('/wallet/')) {
    const rest = url.pathname.replace(/^\/wallet\/[a-z0-9-]+/, '');
    const auth = request.headers.get('authorization') || '';
    const parts = rest.split('/').filter(Boolean);
    if (rest === '/v1/log' && request.method === 'POST') return new Response(null, { status: 200 });
    if (parts[0] !== 'v1') return json({ error: 'Not found' }, 404);
    if (env.APPLE_PASS_TYPE_ID && parts.includes('registrations') && parts[4] && parts[4] !== env.APPLE_PASS_TYPE_ID) return new Response(null, { status: 404 });
    // /v1/devices/<dev>/registrations/<passType>/<serial>
    if (parts[1] === 'devices' && parts[3] === 'registrations' && parts.length === 6) {
      const dev = parts[2].slice(0, 128); const card = await getCard(parts[5]);
      if (!card || !timingSafeEqual(auth, `ApplePass ${card.token}`)) return new Response(null, { status: 401 });
      const index = new Set((await storage.get(`loy:dev:${dev}`)) || []);
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        const existed = Boolean(card.devices?.[dev]);
        card.devices = { ...(card.devices || {}), [dev]: String(body.pushToken || '').slice(0, 200) };
        index.add(card.serial);
        await storage.put({ [`loy:card:${card.serial}`]: card, [`loy:dev:${dev}`]: [...index] });
        return new Response(null, { status: existed ? 200 : 201 });
      }
      if (request.method === 'DELETE') {
        if (card.devices) delete card.devices[dev];
        index.delete(card.serial);
        await storage.put(`loy:card:${card.serial}`, card);
        if (index.size) await storage.put(`loy:dev:${dev}`, [...index]); else await storage.delete(`loy:dev:${dev}`);
        return new Response(null, { status: 200 });
      }
    }
    // /v1/devices/<dev>/registrations/<passType>?passesUpdatedSince=
    if (parts[1] === 'devices' && parts[3] === 'registrations' && parts.length === 5 && request.method === 'GET') {
      const serials = (await storage.get(`loy:dev:${parts[2].slice(0, 128)}`)) || [];
      const since = Number(url.searchParams.get('passesUpdatedSince') || 0);
      const cfgVersionAt = Number(room.state.loyalty?.updatedAt || 0);
      const updated = [];
      for (const s of serials) { const c = await getCard(s); if (c && Math.max(c.updatedAt, cfgVersionAt) > since) updated.push(s); }
      if (!updated.length) return new Response(null, { status: 204 });
      return json({ serialNumbers: updated, lastUpdated: String(Date.now()) });
    }
    // /v1/passes/<passType>/<serial>
    if (parts[1] === 'passes' && parts.length === 4 && request.method === 'GET') {
      const card = await getCard(parts[3]);
      if (!card || !timingSafeEqual(auth, `ApplePass ${card.token}`)) return new Response(null, { status: 401 });
      try {
        const bytes = await buildPkpass({ card, cfg: cfg(), shop, origin, env });
        return new Response(bytes, { headers: { 'content-type': 'application/vnd.apple.pkpass', 'last-modified': new Date(Math.max(card.updatedAt, Number(room.state.loyalty?.updatedAt || 0))).toUTCString(), 'cache-control': 'no-store' } });
      } catch (e) { return json({ error: e.message }, e.status || 500); }
    }
    return json({ error: 'Not found' }, 404);
  }

  const path = url.pathname.replace('/api/loyalty', '') || '/';
  const body = ['POST', 'PUT'].includes(request.method) && !path.startsWith('/asset') ? await request.json().catch(() => ({})) : {};

  // Lo mínimo para pintar la página pública de alta (sin estadísticas ni nada interno).
  if (path === '/public' && request.method === 'GET') {
    const c = cfg();
    return json({ config: { enabled: c.enabled, programName: c.programName, businessName: c.businessName, stampsRequired: c.stampsRequired, reward: c.reward, stampLabel: c.stampLabel, terms: c.terms, colors: c.colors, assets: c.assets, messages: (c.messages || []).slice(0, 5) }, wallet: walletStatus(env) });
  }

  if (path === '/status' && request.method === 'GET') {
    return json({ wallet: walletStatus(env), pinSet: Boolean(await storage.get('loy:pin')), config: cfg() });
  }

  // Alta anónima desde el QR: no se pide ningún dato; el cliente es «Cliente <código>».
  if (path === '/join' && request.method === 'POST') {
    const c = cfg();
    if (!c.enabled) return json({ error: 'La tarjeta de fidelidad no está activa en este local.' }, 409);
    if (!body.consent) return json({ error: 'Hace falta aceptar las condiciones.' }, 400);
    let serial; do { serial = newCode(8); } while (await storage.get(`loy:card:${serial}`));
    const now = Date.now();
    const card = { serial, token: newCode(24) + newCode(8), name: `Cliente ${serial.slice(0, 4)}`, stamps: 0, stampLog: [], cycles: [], rewardsAvailable: 0, rewardsRedeemed: 0, totalStamps: 0, createdAt: now, updatedAt: now, devices: {}, history: [{ at: now, type: 'join' }], marketing: Boolean(body.marketing) };
    await storage.put(`loy:card:${serial}`, card);
    bumpStats({ members: 1 }); await saveState();
    return json({ card: publicCard(card, c), token: card.token });
  }

  // Lo que ve el cliente en su móvil (con su token).
  if (path === '/card' && request.method === 'GET') {
    const card = await getCard(url.searchParams.get('serial'));
    if (!card || !timingSafeEqual(url.searchParams.get('token') || '', card.token)) return json({ error: 'Tarjeta no encontrada' }, 404);
    const c = cfg();
    return json({ card: publicCard(card, c), config: { programName: c.programName, businessName: c.businessName, reward: c.reward, stampLabel: c.stampLabel, colors: c.colors, assets: c.assets, terms: c.terms, messages: (c.messages || []).slice(0, 5) }, wallet: walletStatus(env) });
  }

  if (path === '/pkpass' && request.method === 'GET') {
    const card = await getCard(url.searchParams.get('serial'));
    if (!card || !timingSafeEqual(url.searchParams.get('token') || '', card.token)) return json({ error: 'Tarjeta no encontrada' }, 404);
    if (!walletStatus(env).apple) return json({ error: 'Apple Wallet aún no está configurado en este local.' }, 503);
    try {
      const bytes = await buildPkpass({ card, cfg: cfg(), shop, origin, env });
      return new Response(bytes, { headers: { 'content-type': 'application/vnd.apple.pkpass', 'content-disposition': `attachment; filename="tarjeta-${shop}.pkpass"`, 'cache-control': 'no-store' } });
    } catch (e) { return json({ error: e.message }, e.status || 500); }
  }

  if (path === '/google' && request.method === 'GET') {
    const card = await getCard(url.searchParams.get('serial'));
    if (!card || !timingSafeEqual(url.searchParams.get('token') || '', card.token)) return json({ error: 'Tarjeta no encontrada' }, 404);
    if (!walletStatus(env).google) return json({ error: 'Google Wallet aún no está configurado en este local.' }, 503);
    card.googleSaved = true; await storage.put(`loy:card:${card.serial}`, card);
    return json({ saveUrl: await googleSaveUrl({ card, cfg: cfg(), shop, origin, env }) });
  }

  // ── a partir de aquí, solo equipo (PIN opcional del local) ──
  if (!(await staffOk())) return json({ error: 'PIN de fidelidad incorrecto' }, 401);

  if (path === '/lookup' && request.method === 'GET') {
    const card = await getCard(url.searchParams.get('code'));
    return card ? json({ card: publicCard(card, cfg()) }) : json({ error: 'No hay ninguna tarjeta con ese código' }, 404);
  }

  if (path === '/stamp' && request.method === 'POST') {
    const c = cfg(); const card = await getCard(body.code);
    if (!card) return json({ error: 'No hay ninguna tarjeta con ese código' }, 404);
    const next = applyStamps(card, body.count, c.stampsRequired, Date.now()); const earned = next.earned; delete next.earned;
    next.updatedAt = Date.now(); next.history = [{ at: next.updatedAt, type: 'stamp', count: clampInt(body.count, 1, 20, 1) }, ...(card.history || [])].slice(0, 50);
    await storage.put(`loy:card:${card.serial}`, next);
    bumpStats({ stamps: clampInt(body.count, 1, 20, 1), rewards: earned }); await saveState();
    propagate(next, { notifyGoogle: earned > 0 });
    return json({ card: publicCard(next, c), earned });
  }

  if (path === '/redeem' && request.method === 'POST') {
    const c = cfg(); const card = await getCard(body.code);
    if (!card) return json({ error: 'No hay ninguna tarjeta con ese código' }, 404);
    if (card.rewardsAvailable < 1) return json({ error: 'Esta tarjeta no tiene premios pendientes' }, 409);
    card.rewardsAvailable -= 1; card.rewardsRedeemed = (card.rewardsRedeemed || 0) + 1; card.updatedAt = Date.now();
    card.history = [{ at: card.updatedAt, type: 'redeem' }, ...(card.history || [])].slice(0, 50);
    await storage.put(`loy:card:${card.serial}`, card);
    bumpStats({ redeemed: 1 }); await saveState();
    propagate(card);
    return json({ card: publicCard(card, c) });
  }

  if (path === '/members' && request.method === 'GET') {
    const c = cfg(); const list = [];
    for (const card of (await storage.list({ prefix: 'loy:card:' })).values()) list.push(publicCard(card, c));
    list.sort((a, b) => b.updatedAt - a.updatedAt);
    return json({ members: list.slice(0, 1000), total: list.length });
  }

  if (path === '/config' && request.method === 'PUT') {
    const next = sanitizeLoyaltyConfig(body, room.state.loyalty);
    next.updatedAt = Date.now();
    room.state.loyalty = next; await saveState();
    if (body.pin !== undefined) {
      const pin = String(body.pin || '').replace(/\D/g, '').slice(0, 8);
      if (pin) await storage.put('loy:pin', hexOf(await sha('SHA-256', enc.encode(`${shop}:${pin}`)))); else await storage.delete('loy:pin');
    }
    let google = null;
    if (walletStatus(env).google) google = await googleSyncClass(env, { cfg: next, shop, origin, env }).then(r => r.ok ? 'ok' : `error ${r.status}: ${r.data?.error?.message || ''}`.trim()).catch(e => e.message);
    return json({ config: next, google });
  }

  // Imágenes generadas en el navegador (icono, logo, fondo en gris y una tira por número de sellos).
  if (path === '/asset' && request.method === 'PUT') {
    if (!env.MEDIA) return json({ error: 'Almacenamiento R2 (MEDIA) no configurado' }, 503);
    const kind = url.searchParams.get('kind');
    if (!['icon', 'logo', 'strip', 'background'].includes(kind)) return json({ error: 'Tipo no válido' }, 400);
    const n = kind === 'strip' ? clampInt(url.searchParams.get('n'), 0, 20, 0) : null;
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length < 8 || bytes.length > 1_500_000 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return json({ error: 'Se esperaba un PNG de hasta 1,5 MB' }, 400);
    const stamp = `${Date.now().toString(36)}${newCode(4).toLowerCase()}`;
    const key = `${shop}/loyalty/photo-${kind}${n ?? ''}-${stamp}.png`;
    await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: 'image/png' } });
    const c = cfg(); const assets = { ...(c.assets || {}), strips: [...(c.assets?.strips || [])] };
    const old = kind === 'strip' ? assets.strips[n] : assets[kind];
    if (kind === 'strip') assets.strips[n] = `/media/${key}`; else assets[kind] = `/media/${key}`;
    if (old?.startsWith('/media/')) await env.MEDIA.delete(old.slice(7)).catch(() => {});
    room.state.loyalty = { ...c, assets, updatedAt: Date.now() }; await saveState();
    return json({ url: `/media/${key}` });
  }

  // Aviso a todos: se escribe en el reverso del pase (Apple lo notifica por changeMessage)
  // y como mensaje de la clase en Google Wallet.
  if (path === '/broadcast' && request.method === 'POST') {
    const c = cfg();
    const title = cleanText(body.title, 60); const text = cleanText(body.body, 300);
    if (!text) return json({ error: 'Escribe el mensaje' }, 400);
    const today = new Date().toISOString().slice(0, 10);
    const sentToday = (c.messages || []).filter(m => new Date(m.at).toISOString().slice(0, 10) === today).length;
    if (sentToday >= 3) return json({ error: 'Máximo 3 avisos al día (límite de Google Wallet y para no cansar a los clientes).' }, 429);
    const id = `m${Date.now().toString(36)}`;
    const msg = { id, title, body: text, at: Date.now(), apple: 0, appleFailed: 0, google: null };
    c.messages = [msg, ...(c.messages || [])].slice(0, 30);
    c.updatedAt = Date.now();
    room.state.loyalty = c; await saveState();
    const status = walletStatus(env);
    if (status.applePush) {
      for (const card of (await storage.list({ prefix: 'loy:card:' })).values()) {
        for (const token of Object.values(card.devices || {})) { const r = await pushApple(env, token); if (r.ok) msg.apple++; else msg.appleFailed++; }
      }
    }
    if (status.google) msg.google = await googleBroadcast(env, { shop, title, body: text, id }).then(r => r.ok ? 'ok' : `error ${r.status}: ${r.data?.error?.message || ''}`).catch(e => e.message);
    const latest = cfg(); latest.messages = (latest.messages || []).map(m => m.id === id ? msg : m); room.state.loyalty = latest; await saveState();
    return json({ message: msg, wallet: status });
  }

  return json({ error: 'Not found' }, 404);
}
