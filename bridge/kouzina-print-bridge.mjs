#!/usr/bin/env node
// Kouzina Print Bridge
// --------------------
// Servicio local mínimo (Node.js 18+, sin dependencias) que recibe tiques
// ESC/POS ya generados por Kouzina Hub desde el navegador y los envía por TCP
// (RAW, puerto 9100) a las impresoras de red del local.
//
//   node bridge/kouzina-print-bridge.mjs
//
// Seguridad:
// - Escucha solo en 127.0.0.1 (no accesible desde la red) salvo que se
//   indique KOUZINA_BRIDGE_HOST.
// - Cada petición debe llevar el código de vinculación (cabecera
//   x-kouzina-token). Se genera al primer arranque y se guarda en
//   ~/.kouzina-print-bridge.json.
// - Solo imprime en direcciones IP privadas (LAN): no puede usarse para
//   conectar con máquinas de Internet.
// - Opcional: KOUZINA_ALLOWED_ORIGINS="https://mi-local.workers.dev,..."
//   limita qué webs pueden usarlo.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export const VERSION = '1.0.0';
const CONFIG_PATH = process.env.KOUZINA_BRIDGE_CONFIG || path.join(os.homedir(), '.kouzina-print-bridge.json');
const MAX_JOB_BYTES = 512 * 1024;

export function loadOrCreateConfig(file = CONFIG_PATH) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && typeof saved.token === 'string' && saved.token.length >= 16) return saved;
  } catch (_) {}
  const config = { token: crypto.randomBytes(9).toString('base64url'), createdAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
  return config;
}

export function isPrivateIPv4(host) {
  if (!net.isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function sendRaw(host, port, data, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const fail = error => { socket.destroy(); reject(error); };
    socket.setTimeout(timeoutMs, () => fail(new Error(`la impresora ${host}:${port} no responde`)));
    socket.once('error', error => fail(new Error(`no se pudo conectar con ${host}:${port} (${error.code || error.message})`)));
    socket.once('connect', () => socket.end(data, () => resolve()));
  });
}

// Una cola por impresora y reintentos con espera creciente: si la impresora
// está sin papel o reiniciándose, el tique sale en cuanto vuelve.
const queues = new Map();
export function enqueue(host, port, data, { retries = 3, send = sendRaw, baseDelayMs = 700 } = {}) {
  const key = `${host}:${port}`;
  const run = async () => {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try { await send(host, port, data); return { attempts: attempt + 1 }; }
      catch (error) { lastError = error; if (attempt < retries) await new Promise(r => setTimeout(r, baseDelayMs * 2 ** attempt)); }
    }
    throw lastError;
  };
  const job = (queues.get(key) || Promise.resolve()).catch(() => {}).then(run);
  queues.set(key, job);
  return job;
}

export function createBridgeServer({ token, allowedOrigins = [], send = sendRaw, retries = 3 } = {}) {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const originAllowed = !allowedOrigins.length || allowedOrigins.includes(origin);
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': originAllowed && origin ? origin : 'null',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-kouzina-token',
      // Chrome (Private Network Access) lo exige para que una web pública hable con localhost.
      'access-control-allow-private-network': 'true',
      vary: 'origin'
    };
    const reply = (status, body) => { res.writeHead(status, headers); res.end(JSON.stringify(body)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end(); }
    if (!originAllowed) return reply(403, { error: 'origen no autorizado' });
    if (!safeEqual(req.headers['x-kouzina-token'], token)) return reply(401, { error: 'código de vinculación incorrecto' });
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/status') return reply(200, { ok: true, version: VERSION });
    if (req.method !== 'POST' || url.pathname !== '/print') return reply(404, { error: 'ruta no encontrada' });
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > MAX_JOB_BYTES * 1.5) return reply(413, { error: 'tique demasiado grande' }); }
    let job;
    try { job = JSON.parse(raw); } catch (_) { return reply(400, { error: 'JSON no válido' }); }
    const host = String(job.host || '').trim();
    const port = Number(job.port || 9100);
    if (!isPrivateIPv4(host)) return reply(400, { error: 'la IP de la impresora debe ser de la red local (p. ej. 192.168.x.x)' });
    if (!Number.isInteger(port) || port < 1 || port > 65535) return reply(400, { error: 'puerto no válido' });
    const data = Buffer.from(String(job.data || ''), 'base64');
    if (!data.length || data.length > MAX_JOB_BYTES) return reply(400, { error: 'tique vacío o demasiado grande' });
    try {
      const result = await enqueue(host, port, data, { send, retries });
      console.log(`[${new Date().toLocaleTimeString('es-ES')}] ${job.station || '-'} → ${host}:${port} · ${data.length} bytes · ${result.attempts} intento(s)`);
      reply(200, { ok: true, attempts: result.attempts });
    } catch (error) {
      console.error(`[${new Date().toLocaleTimeString('es-ES')}] ERROR ${host}:${port}: ${error.message}`);
      reply(502, { error: error.message });
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const config = loadOrCreateConfig();
  const host = process.env.KOUZINA_BRIDGE_HOST || '127.0.0.1';
  const port = Number(process.env.KOUZINA_BRIDGE_PORT || 9101);
  const allowedOrigins = String(process.env.KOUZINA_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  createBridgeServer({ token: config.token, allowedOrigins }).listen(port, host, () => {
    console.log(`Kouzina Print Bridge ${VERSION} escuchando en http://${host}:${port}`);
    console.log(`Código de vinculación: ${config.token}`);
    console.log('Cópialo en Kouzina Hub → Hardware e impresoras → Kouzina Print Bridge.');
  });
}
