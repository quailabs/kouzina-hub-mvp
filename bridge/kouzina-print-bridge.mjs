#!/usr/bin/env node
// Kouzina Print Bridge
// --------------------
// Servicio local mínimo (Node.js 18+, sin dependencias) que recibe tiques
// ESC/POS ya generados por Kouzina Hub desde el navegador y los envía:
//  - por TCP (RAW, puerto 9100) a las impresoras de red del local, o
//  - en modo RAW a una impresora instalada en el ordenador (USB con su driver
//    de Windows, o cola CUPS en macOS/Linux). El cajón conectado a esa
//    impresora se abre igual, porque el pulso ESC/POS viaja dentro del tique.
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
import { execFile } from 'node:child_process';

export const VERSION = '1.1.0';
export const CONFIG_PATH = process.env.KOUZINA_BRIDGE_CONFIG || path.join(os.homedir(), '.kouzina-print-bridge.json');
const MAX_JOB_BYTES = 512 * 1024;

export function loadOrCreateConfig(file = CONFIG_PATH) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && typeof saved.token === 'string' && saved.token.length >= 12) return saved;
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
    let connected = false;
    // Si ya se empezó a enviar el tique, la impresora puede haberlo impreso:
    // ese error no se reintenta, para no sacar el tique dos veces.
    const fail = error => { socket.destroy(); if (connected) error.sent = true; reject(error); };
    socket.setTimeout(timeoutMs, () => fail(new Error(`la impresora ${host}:${port} no responde`)));
    socket.once('error', error => fail(new Error(`no se pudo conectar con ${host}:${port} (${error.code || error.message})`)));
    socket.once('connect', () => { connected = true; socket.end(data, () => resolve()); });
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
      catch (error) {
        lastError = error;
        if (error.sent) break; // ya pudo imprimirse: no repetir
        if (attempt < retries) await new Promise(r => setTimeout(r, baseDelayMs * 2 ** attempt));
      }
    }
    throw lastError;
  };
  const job = (queues.get(key) || Promise.resolve()).catch(() => {}).then(run);
  queues.set(key, job);
  return job;
}

// --- Impresoras instaladas en el sistema -------------------------------------
function run(cmd, args, { env, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: { ...process.env, ...env }, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim().split('\n').slice(-2).join(' ') || 'error del sistema'));
      else resolve(String(stdout));
    });
  });
}
// -EncodedCommand (UTF-16LE en base64) evita cualquier problema de comillas en Windows.
export const psArgs = script => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
// Envío RAW a la cola de impresión de Windows (winspool). El nombre de la
// impresora y el fichero llegan por variables de entorno, nunca interpolados.
const WINDOWS_RAW_PRINT = `
$ErrorActionPreference = 'Stop'
if (-not ('KzRaw' -as [type])) {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public class KzRaw {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet=CharSet.Unicode, SetLastError=true)] static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("No se puede abrir la impresora (error " + Marshal.GetLastWin32Error() + ")");
    try {
      DOCINFO di = new DOCINFO(); di.pDocName = "Kouzina Hub"; di.pDataType = "RAW";
      if (StartDocPrinter(h, 1, di) == 0) throw new Exception("La cola no acepta trabajos RAW (error " + Marshal.GetLastWin32Error() + "). Instala la impresora con el driver del fabricante o 'Generic / Text Only'.");
      try { StartPagePrinter(h); int w; if (!WritePrinter(h, data, data.Length, out w) || w != data.Length) throw new Exception("Error al enviar a la impresora (" + Marshal.GetLastWin32Error() + ")"); EndPagePrinter(h); }
      finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@
}
[KzRaw]::Send($env:KZ_PRINTER, [IO.File]::ReadAllBytes($env:KZ_FILE))
`;

export async function listSystemPrinters({ platform = process.platform, exec = run } = {}) {
  if (platform === 'win32') {
    const out = await exec('powershell.exe', psArgs('Get-Printer | Select-Object Name,DriverName,PortName | ConvertTo-Json -Compress'));
    const parsed = out.trim() ? JSON.parse(out) : [];
    return [].concat(parsed).map(p => ({ name: p.Name, driver: p.DriverName || '', port: p.PortName || '' }));
  }
  const out = await exec('lpstat', ['-e']).catch(() => '');
  return out.split('\n').map(s => s.trim()).filter(Boolean).map(name => ({ name, driver: '', port: '' }));
}

export async function sendSystem(printer, data, { platform = process.platform, exec = run } = {}) {
  const file = path.join(os.tmpdir(), `kouzina-${crypto.randomBytes(6).toString('hex')}.bin`);
  fs.writeFileSync(file, data);
  try {
    if (platform === 'win32') await exec('powershell.exe', psArgs(WINDOWS_RAW_PRINT), { env: { KZ_PRINTER: printer, KZ_FILE: file } });
    else await exec('lp', ['-d', printer, '-o', 'raw', file]);
  } finally { fs.rmSync(file, { force: true }); }
}

// --- Búsqueda de impresoras de red (puerto 9100) en la red local -------------
export function localSubnets(interfaces = os.networkInterfaces()) {
  const nets = new Set();
  for (const list of Object.values(interfaces)) for (const i of list || []) {
    if (i.family !== 'IPv4' && i.family !== 4) continue;
    if (i.internal || !isPrivateIPv4(i.address) || i.address.startsWith('127.')) continue;
    nets.add(i.address.split('.').slice(0, 3).join('.'));   // se explora la /24 del equipo
  }
  return [...nets];
}
function probe(host, port, timeoutMs) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const done = ok => { socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('error', () => done(false));
    socket.once('connect', () => done(true));
  });
}
export async function scanNetwork({ subnets = localSubnets(), port = 9100, timeoutMs = 500, concurrency = 64, probeFn = probe } = {}) {
  const hosts = subnets.slice(0, 4).flatMap(prefix => Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`));
  const found = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, hosts.length) }, async () => {
    while (next < hosts.length) { const host = hosts[next++]; if (await probeFn(host, port, timeoutMs)) found.push(host); }
  }));
  return found.sort((a, b) => Number(a.split('.')[3]) - Number(b.split('.')[3])).map(host => ({ host, port }));
}

export function createBridgeServer({ token, allowedOrigins = [], send = sendRaw, sendToSystem = sendSystem, listPrinters = listSystemPrinters, scan = scanNetwork, retries = 3 } = {}) {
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
    if (req.method === 'GET' && url.pathname === '/status') return reply(200, { ok: true, version: VERSION, platform: process.platform, features: ['network', 'system', 'scan'] });
    if (req.method === 'GET' && url.pathname === '/printers') {
      try { return reply(200, { printers: await listPrinters() }); }
      catch (error) { return reply(500, { error: `no se pudieron listar las impresoras: ${error.message}` }); }
    }
    if (req.method === 'GET' && url.pathname === '/scan') {
      try { return reply(200, { printers: await scan() }); }
      catch (error) { return reply(500, { error: `no se pudo explorar la red: ${error.message}` }); }
    }
    if (req.method !== 'POST' || url.pathname !== '/print') return reply(404, { error: 'ruta no encontrada' });
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > MAX_JOB_BYTES * 1.5) return reply(413, { error: 'tique demasiado grande' }); }
    let job;
    try { job = JSON.parse(raw); } catch (_) { return reply(400, { error: 'JSON no válido' }); }
    const data = Buffer.from(String(job.data || ''), 'base64');
    if (!data.length || data.length > MAX_JOB_BYTES) return reply(400, { error: 'tique vacío o demasiado grande' });
    if (job.printer != null) {
      // Impresora instalada en el ordenador (USB con driver, o cola del sistema).
      const printer = String(job.printer).trim();
      let installed;
      try { installed = await listPrinters(); } catch (error) { return reply(500, { error: `no se pudieron listar las impresoras: ${error.message}` }); }
      if (!installed.some(p => p.name === printer)) return reply(400, { error: `la impresora "${printer}" no está instalada en este ordenador` });
      try {
        const result = await enqueue(`sistema:${printer}`, 0, data, { send: (_h, _p, d) => sendToSystem(printer, d), retries: 1 });
        console.log(`[${new Date().toLocaleTimeString('es-ES')}] ${job.station || '-'} → ${printer} · ${data.length} bytes · ${result.attempts} intento(s)`);
        return reply(200, { ok: true, attempts: result.attempts });
      } catch (error) {
        console.error(`[${new Date().toLocaleTimeString('es-ES')}] ERROR ${printer}: ${error.message}`);
        return reply(502, { error: error.message });
      }
    }
    const host = String(job.host || '').trim();
    const port = Number(job.port || 9100);
    if (!isPrivateIPv4(host)) return reply(400, { error: 'la IP de la impresora debe ser de la red local (p. ej. 192.168.x.x)' });
    if (!Number.isInteger(port) || port < 1 || port > 65535) return reply(400, { error: 'puerto no válido' });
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
if (isMain && process.argv.includes('--show-token')) {
  console.log(loadOrCreateConfig().token);
} else if (isMain) {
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
