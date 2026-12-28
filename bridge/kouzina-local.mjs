#!/usr/bin/env node
// Kouzina Local · servidor del local
// ----------------------------------
// Ejecuta en el ordenador del restaurante la MISMA lógica que la nube
// (src/worker.js · RestaurantRoom) para que la sala, la cocina, los cobros,
// las facturas, las impresoras y el cajón funcionen aunque se caiga internet.
//
//  - Sirve la app a las tablets y móviles del equipo por el wifi del local:
//      http://<IP-del-ordenador>:9101
//  - Guarda los datos en disco (carpeta data/) y difunde los cambios en tiempo
//    real por WebSocket a todos los dispositivos del local.
//  - Imprime comandas de cocina, facturas y abre el cajón ÉL MISMO, sin
//    depender de que haya un navegador abierto.
//  - Cuando hay internet: recoge los pedidos QR y avisos que llegan a la nube,
//    sube una copia del estado (vista Owner en remoto) y remite las facturas
//    a la AEAT con el certificado del presentador.
//  - Mantiene las rutas del Print Bridge (/status, /print, /printers, /scan)
//    para navegadores que lo usen como antes.
//
//   node kouzina-local.mjs            (Node.js 18+, sin dependencias)
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import dgram from 'node:dgram';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isOffSubnet, joinPrinterNetwork } from './netjoin.mjs';
import { createXadesSigner } from './xades.mjs';
import { loadPerfil, seedOf, fillState, forgetTicketBrand, withTicketDefaults, withoutTicketDefaults, resolveConfig, importShop, previousShop, hasActivity } from './perfil.mjs';
import { createBridgeServer, loadOrCreateConfig, CONFIG_PATH, sendRaw, sendSystem, listSystemPrinters, scanNetwork, enqueue, isPrivateIPv4, VERSION as BRIDGE_VERSION } from './kouzina-print-bridge.mjs';

export const VERSION = '2.3.0';
const configPath = () => process.env.KOUZINA_BRIDGE_CONFIG || CONFIG_PATH;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const firstExisting = (...candidates) => candidates.find(p => fs.existsSync(p));
export const APP_DIR = firstExisting(path.join(HERE, 'app'), path.join(HERE, '..', 'public'));
const SRC_DIR = firstExisting(path.join(HERE, 'src'), path.join(HERE, '..', 'src'));
const require = createRequire(import.meta.url);
const Escpos = require(path.join(APP_DIR, 'escpos.js'));
// Cliente para el que se hizo este ejecutable (fabrica/). null en el instalador genérico.
export const PERFIL = loadPerfil(HERE);
const readSaved = () => { try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch (_) { return {}; } };
const writeSaved = saved => fs.writeFileSync(configPath(), JSON.stringify(saved, null, 2), { mode: 0o600 });
const loadDemo = () => import(pathToFileURL(path.join(SRC_DIR, 'demo.js')).href);
const isLoopback = req => /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '');

// --- Almacenamiento en disco con la misma interfaz que un Durable Object ----
export function createDiskStorage(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = key => path.join(dir, encodeURIComponent(key) + '.json');
  const read = key => { try { return JSON.parse(fs.readFileSync(file(key), 'utf8')); } catch (_) { return undefined; } };
  // Los datos llegan al disco antes de sustituir a los anteriores: un corte de luz no deja a
  // medias el estado, el libro de ventas ni una factura.
  const write = (key, value) => {
    const f = file(key), tmp = f + '.tmp', fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, JSON.stringify(value)); if (!key.startsWith('__')) fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, f);
  };
  let alarmTimer = null, alarmAt = read('__alarm') ?? null, onAlarm = null;
  const arm = () => {
    clearTimeout(alarmTimer); alarmTimer = null;
    if (alarmAt == null || !onAlarm) return;
    alarmTimer = setTimeout(async () => { alarmAt = null; write('__alarm', null); try { await onAlarm(); } catch (e) { console.error('Alarma:', e.message); } }, Math.max(0, alarmAt - Date.now()));
    alarmTimer.unref?.();
  };
  return {
    async get(key) { if (Array.isArray(key)) { const m = new Map(); for (const k of key) { const v = read(k); if (v !== undefined) m.set(k, v); } return m; } return read(key); },
    async put(key, value) { if (typeof key === 'object') { for (const [k, v] of Object.entries(key)) write(k, v); } else write(key, value); },
    async delete(key) { fs.rmSync(file(key), { force: true }); },
    async list({ prefix = '' } = {}) {
      const out = new Map();
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.json')) continue;
        const key = decodeURIComponent(name.slice(0, -5));
        if (key.startsWith(prefix) && !key.startsWith('__')) out.set(key, read(key));
      }
      return out;
    },
    async getAlarm() { return alarmAt; },
    async setAlarm(at) { alarmAt = Number(at); write('__alarm', alarmAt); arm(); },
    setAlarmHandler(fn) { onAlarm = fn; arm(); }
  };
}

// --- Certificado de la AEAT con TLS mutuo (sustituye al binding de Cloudflare)
export function createAeatFetcher({ pfxPath, passphrase }) {
  const pfx = fs.readFileSync(pfxPath);
  return {
    fetch(url, init = {}) {
      return new Promise((resolve, reject) => {
        const req = https.request(url, { method: init.method || 'GET', headers: init.headers, pfx, passphrase, timeout: 60000 }, res => {
          const chunks = []; res.on('data', c => chunks.push(c));
          res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })));
        });
        req.on('timeout', () => req.destroy(new Error('la AEAT no responde')));
        req.on('error', reject);
        init.signal?.addEventListener?.('abort', () => req.destroy(new Error('tiempo de espera agotado')));
        req.end(init.body);
      });
    }
  };
}

// --- WebSocket mínimo (solo texto) para el tiempo real del local ------------
function wsAccept(key) { return crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64'); }
function wsFrame(text) {
  const payload = Buffer.from(text);
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x81, len]) : len < 65536 ? Buffer.from([0x81, 126, len >> 8, len & 255]) : Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(len)); return b; })()]);
  return Buffer.concat([head, payload]);
}
export function upgradeWebSocket(req, socket, sockets, onOpen) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${wsAccept(key)}\r\n\r\n`);
  const client = { send: text => { if (!socket.destroyed) socket.write(wsFrame(text)); }, close: () => socket.end() };
  sockets.add(client);
  let buffer = Buffer.alloc(0);
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f, masked = buffer[1] & 0x80;
      let len = buffer[1] & 0x7f, offset = 2;
      if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); offset = 4; }
      else if (len === 127) { if (buffer.length < 10) return; len = Number(buffer.readBigUInt64BE(2)); offset = 10; }
      const total = offset + (masked ? 4 : 0) + len;
      if (buffer.length < total) return;
      if (opcode === 0x8) { socket.end(); return; }                      // close
      if (opcode === 0x9) socket.write(Buffer.from([0x8a, 0]));           // ping → pong
      buffer = buffer.subarray(total);
    }
  });
  const drop = () => sockets.delete(client);
  socket.on('close', drop); socket.on('error', drop);
  onOpen(client);
}

// De dónde es una comanda o un cobro, para nombrarlo en un aviso.
const placeOf = o => (o.tableId === 'Para recoger' ? `para recoger${o.pickupCode ? ` ${o.pickupCode}` : ''}` : `de ${o.tableId}`);

// --- Primera conexión con la nube: qué se queda de cada lado -----------------
// Manda quien ya factura; si no, quien ya tiene pedidos o cobros (la nube antes que el
// local) y, si nadie ha empezado, la nube con carta propia. Los pedidos abiertos y los
// cobros de los dos se juntan, y lo que ese lado no tenga hecho se toma del otro.
//   rank(clave, valor) → 0 de la demostración · 1 vacío o de partida · 2 hecho a mano
export function joinStates(local, cloud, rank) {
  const cloudLeads = !local.vfLast && (hasActivity(cloud) || (!hasActivity(local) && rank('menu', cloud.menu) === 2));
  const [main, other] = cloudLeads ? [cloud, local] : [local, cloud];
  const joined = { ...other, ...main, settings: { ...other.settings, ...main.settings } };
  for (const key of Object.keys(joined)) if (Array.isArray(joined[key]) && rank(key, other[key]) > rank(key, main[key])) joined[key] = other[key];
  const both = (key, idOf) => { const seen = new Set((main[key] || []).map(idOf)); return [...(main[key] || []), ...(other[key] || []).filter(x => !seen.has(idOf(x)))]; };
  joined.paid = both('paid', p => `${p.id} ${p.paidAt} ${p.part || ''}`).sort((a, b) => b.paidAt - a.paidAt);
  joined.expenses = both('expenses', e => e.id).sort((a, b) => b.createdAt - a.createdAt);
  joined.voids = both('voids', v => v.id).sort((a, b) => b.at - a.at);
  const closed = new Set(joined.paid.filter(p => !p.partial).flatMap(p => [p.id, ...(p.orderIds || [])]));
  joined.orders = both('orders', o => o.id).filter(o => !closed.has(o.id));
  if (!cloud.fiscal?.nif) joined.fiscal = local.fiscal; else if (!local.fiscal?.nif) joined.fiscal = cloud.fiscal;
  delete joined.hub;
  return joined;
}

// --- Servidor del local -------------------------------------------------------
export async function createLocalServer({ config, dataDir, cloudFetch = fetch, printNetwork = sendRaw, printSystem = sendSystem, listPrinters = listSystemPrinters, scan = scanNetwork, log = console.log, joinNetwork = joinPrinterNetwork, offSubnet = isOffSubnet, perfil = PERFIL }) {
  const { RestaurantRoom } = await import(pathToFileURL(path.join(SRC_DIR, 'worker.js')).href);
  const { isDemo, DEMO_MENU } = await loadDemo(), fill = state => fillState(state, perfil, isDemo, DEMO_MENU);
  const storage = createDiskStorage(dataDir);
  // Días y cortes que la nube aún no tiene. Al arrancar no se sabe: se compara con ella.
  const ledger = { compare: true, pending: new Set(), waitUntil: 0, compareAt: 0, old: false, error: '' };
  const put = storage.put;
  storage.put = async (key, value) => { await put(key, value); for (const k of typeof key === 'object' ? Object.keys(key) : [key]) if (/^(ventas|corte):/.test(k)) ledger.pending.add(k); };
  // Impresora con su IP de fábrica en otra red: el servidor se une a esa red
  // (una vez por red y arranque; Windows pide permiso en este ordenador).
  const joinTried = new Map();
  const joinPrinterNet = (host, { force = false } = {}) => {
    const key = String(host).split('.').slice(0, 3).join('.');
    if (!force && joinTried.has(key)) return joinTried.get(key);
    const job = joinNetwork(host).then(r => { log(r.ok ? `Conectado a la red de la impresora ${host}` : `No se pudo conectar a la red de la impresora ${host}: ${r.error}`); return r; });
    joinTried.set(key, job);
    return job;
  };
  const joinOffSubnetPrinters = () => {
    if (!['win32', 'linux'].includes(process.platform)) return;
    for (const st of loadHardware()) if (st?.enabled && st.connection === 'network' && offSubnet(st.address)) joinPrinterNet(st.address);
  };
  const sockets = new Set();
  const env = {};
  if (config.aeat?.pfxPath && fs.existsSync(config.aeat.pfxPath)) {
    env.AEAT_CERT = createAeatFetcher(config.aeat);
    // El mismo certificado del restaurante firma los registros en la modalidad sin remisión.
    env.XADES = createXadesSigner(config.aeat, p => fs.readFileSync(p));
  }
  if (config.aeat?.certType) env.AEAT_CERT_TYPE = config.aeat.certType;
  if (config.producer?.nif) env.KOUZINA_PRODUCER_NIF = config.producer.nif;
  if (config.producer?.name) env.KOUZINA_PRODUCER_NAME = config.producer.name;
  env.KOUZINA_LOCAL = true;
  // Reservas e inventario de Lovable: datos públicos del perfil del cliente (la contraseña se pone en la app).
  if (config.reservas?.url) env.KOUZINA_LOVABLE_URL = config.reservas.url;
  if (config.reservas?.key) env.KOUZINA_LOVABLE_KEY = config.reservas.key;
  env.KOUZINA_INSTALLATION_ID = config.installationId || `LOCAL-${os.hostname()}`.slice(0, 20);
  env.KOUZINA_SEED = seedOf(perfil);
  const ctx = { id: { toString: () => config.shop }, storage, blockConcurrencyWhile: fn => fn(), getWebSockets: () => [...sockets], acceptWebSocket() {} };
  const room = new RestaurantRoom(ctx, env);
  await room.ready;
  if (fill(room.state)) await storage.put('state', room.state);
  room.onBackgroundChange = () => { status.version++; }; // existencias nuevas de Lovable: subir copia a la nube
  storage.setAlarmHandler(() => room.alarm());
  await room.scheduleSubmission(); // lo pendiente de la AEAT y del enlace con Lovable

  const status = { startedAt: Date.now(), ledger: await storage.get('__nube'), cloud: { online: false, lastSyncAt: 0, lastError: config.cloudUrl ? '' : 'sin nube configurada', pulled: 0 }, version: 0, pushedVersion: -1, printer: { lastError: '' } };
  const hardwarePath = path.join(dataDir, '..', 'hardware.json');
  const loadHardware = () => { let list = []; try { list = JSON.parse(fs.readFileSync(hardwarePath, 'utf8')); } catch (_) {} return withTicketDefaults(list, perfil); };
  const saveHardware = list => fs.writeFileSync(hardwarePath, JSON.stringify(withoutTicketDefaults(list, perfil), null, 2));
  const printed = new Set(await storage.get('__printed') || []);
  // Al arrancar no se reimprime lo que ya estaba en cocina.
  if (!(await storage.get('__printed'))) for (const o of room.state.orders || []) printed.add(o.id);

  const down = new Set(); // impresoras que han fallado: hasta que vuelvan, un solo intento
  async function printToStation(stationId, payload) {
    // Con una sola impresora configurada, se usa para todo (comandas, cuentas, facturas).
    const all = loadHardware();
    const known = ['cash', 'kitchen', 'bar'].includes(stationId);
    const st = known ? [all.find(s => s.id === stationId), ...['cash', 'kitchen', 'bar'].map(id => all.find(s => s.id === id))].find(s => s?.enabled) : all.find(s => s.id === stationId);
    if (!st?.enabled) return { ok: false, none: true, error: `la estación ${stationId} no está configurada en el servidor` };
    // Con el diálogo de imprimir, imprime la tablet u ordenador que hace la acción, no el servidor.
    if (st.connection === 'browser') return { ok: false, browser: true, error: 'esta estación imprime desde el diálogo de imprimir del dispositivo' };
    const logo = st.logo || all.find(s => s.logo)?.logo;
    const bytes = payload instanceof Uint8Array || Buffer.isBuffer(payload) ? Buffer.from(payload) : Buffer.from(Escpos.buildTicketBytes(payload, { codepage: st.codepage, width: st.width, logo }));
    try {
      if (st.connection === 'system') await enqueue(`sistema:${st.address}`, 0, bytes, { send: (_h, _p, d) => printSystem(st.address, d), retries: 1 });
      else if (st.connection === 'network') { if (!isPrivateIPv4(st.address)) throw new Error('IP de impresora no válida'); await enqueue(st.address, Number(st.port) || 9100, bytes, { send: printNetwork, retries: down.has(st.address) ? 0 : 3 }); }
      else throw new Error('conexión no soportada en el servidor (usa red o USB con driver)');
      status.printer.lastError = '';
      down.delete(st.address);
      return { ok: true };
    } catch (error) {
      status.printer.lastError = `${stationId}: ${error.message}`;
      down.add(st.address);
      log(`Impresión fallida (${stationId}): ${error.message}`);
      if (st.connection === 'network' && offSubnet(st.address)) {
        const net = String(st.address).split('.').slice(0, 3).join('.');
        return { ok: false, offSubnet: true, error: `la impresora (${st.address}) está en otra red (${net}.x) y este ordenador no está conectado a ella` };
      }
      return { ok: false, error: error.message, sent: Boolean(error.sent) };
    }
  }
  // Lo que no llegó a salir por la impresora (apagada, sin cable o sin red). Se enseña en las
  // pantallas del equipo hasta que alguien lo vuelve a imprimir o lo descarta. Nunca se repite
  // solo: un envío cortado a medias puede haber salido en papel.
  const unprinted = [];
  const printerInfo = () => ({ ...status.printer, pendientes: unprinted.map(({ what, at }) => ({ what, at })) });
  const tellPrinter = aviso => { for (const client of sockets) client.send(JSON.stringify({ type: 'impresora', printer: printerInfo(), aviso })); };
  async function printOut(stationId, payload, what) {
    const r = await printToStation(stationId, payload);
    if (r.ok || r.none || r.browser) return;
    if (what) unprinted.push({ stationId, payload, what: r.sent ? `${what} (quizá a medias)` : what, at: Date.now() });
    if (unprinted.length > 30) unprinted.shift();
    tellPrinter(what ? `La impresora no responde. Sin imprimir: ${what}.` : 'No se pudo abrir el cajón: la impresora no responde.');
  }
  async function printAgain() {
    const list = unprinted.splice(0);
    for (const [i, job] of list.entries()) {
      const r = await printToStation(job.stationId, job.payload);
      if (r.ok) continue;
      unprinted.unshift(...list.slice(i));
      tellPrinter();
      return { ok: false, error: r.error, printed: i };
    }
    tellPrinter();
    return { ok: true, printed: list.length };
  }
  async function afterChange({ action, invoices = [], corte = null } = {}) {
    status.version++;
    // 1) Comandas nuevas en cocina, se tomen donde se tomen.
    for (const order of [...(room.state.orders || [])].reverse()) {
      if (!Escpos.orderNeedsKitchenTicket(order) || printed.has(order.id)) continue;
      printed.add(order.id);
      await printOut('kitchen', Escpos.kitchenTicketBytes(order, { tables: room.state.tables }), `comanda ${placeOf(order)}`);
    }
    for (const gone of Escpos.takeCancelled(room.state.voids, printed)) await printOut('kitchen', Escpos.cancelTicketBytes(gone, { tables: room.state.tables }), `anulación ${placeOf(gone)}`);
    await storage.put('__printed', [...printed].slice(-500));
    // 2) Cajón tras un cobro en efectivo, una entrada o salida de dinero, o para contar la caja.
    const paying = action && ['order.pay', 'order.pay.partial', 'table.account.close'].includes(action.type);
    if ((paying && /efectivo/i.test(String(action.method || '')) && !action.courtesy) || ['cash.move', 'cash.drawer'].includes(action?.type)) {
      const cash = loadHardware().find(s => s.id === 'cash');
      if (cash?.enabled && cash.drawer) await printOut('cash', Escpos.drawerKickBytes());
    }
    // 3) Tique de caja al cobrar (con la factura simplificada si se emitió).
    const st = room.state;
    const cash = loadHardware().find(s => s.id === 'cash');
    const ctx = { fiscal: st.fiscal || {}, menu: st.menu, tables: st.tables, footerText: cash?.footerSale };
    if (!loadHardware().some(s => s.enabled)) return;
    if (corte) await printOut('cash', Escpos.cashTicket(corte, { fiscal: st.fiscal, venue: st.settings?.venueName }), 'corte de caja');
    for (const numSerie of invoices) {
      const invoice = (st.invoices || []).find(i => i.numSerie === numSerie);
      if (invoice) await printOut('cash', Escpos.saleReceipt({ ...ctx, invoice }), `factura ${numSerie}`);
    }
    const closing = action && ['order.pay', 'table.account.close'].includes(action.type);
    if (closing && !invoices.length && cash?.receiptOnPay !== false && st.paid?.[0] && !st.paid[0].partial) {
      await printOut('cash', Escpos.saleReceipt({ ...ctx, sale: st.paid[0] }), `tique ${placeOf(st.paid[0])}`);
    }
  }
  async function applyAction(action) {
    const res = await room.fetch(new Request(`http://local/api/action?shop=${config.shop}`, { method: 'POST', body: JSON.stringify(action) }));
    const body = await res.json();
    if (res.ok && !body.repetido) afterChange({ action, invoices: body.invoices || [], corte: body.corte }).catch(e => log('Tras el cambio:', e.message));
    return { res, body };
  }

  // --- Sincronización con la nube ---------------------------------------------
  // El libro de ventas de la nube, entero. Una nube sin cortes de caja (404) no tiene.
  async function downloadLedger(hub) {
    const values = {};
    for (let after = ''; ;) {
      const r = await hub('GET', 'libro', null, `&despues=${encodeURIComponent(after)}`);
      if (r.status === 404) return {};
      if (!r.ok) throw new Error(`nube ${r.status}: ${(await r.json().catch(() => ({}))).error || 'no se pudieron leer las ventas'}`);
      const page = await r.json();
      Object.assign(values, page.claves);
      if (!page.sigue) return values;
      after = page.sigue;
    }
  }
  // Primera conexión: el local continúa donde lo dejó la nube (carta, mesas, pedidos
  // abiertos, ventas, cortes de caja, numeración y huella de las facturas). Las ventas se
  // bajan antes del alta: si se corta a medias, en la nube no ha cambiado nada.
  async function adoptCloud(hub) {
    const sales = await downloadLedger(hub);
    const r = await hub('POST', 'adopt');
    if (!r.ok) throw new Error(`nube ${r.status}: ${(await r.json().catch(() => ({}))).error || 'no se pudo dar de alta el servidor local'}`);
    const { state: cloudState, invoices = [] } = await r.json();
    await room.exclusive(async () => {
      const local = room.state;
      if (local.vfLast && cloudState.vfLast && local.vfLast.huella !== cloudState.vfLast.huella) {
        throw new Error('la nube y este servidor ya tienen facturas distintas; contacta con soporte antes de seguir');
      }
      if (local.vfLast && cloudState.vfLast) return;
      // Una copia de cada lado tal como estaba, por si hay que recuperar algo a mano.
      await storage.put('__alta', { at: Date.now(), local, nube: cloudState });
      const seed = seedOf(perfil) || {};
      const rank = (key, value) => (isDemo(key, value) ? 0 : value === undefined || JSON.stringify(value) === '[]' || JSON.stringify(value) === JSON.stringify(seed[key]) ? 1 : 2);
      const merged = await room.caja.adopt(sales, cloudState, (mine, cloud) => { const state = joinStates(mine, cloud, rank); fill(state); return state; });
      const entries = { state: merged };
      for (const inv of invoices) entries[`inv:${inv.numSerie}`] = inv;
      await storage.put(entries);
      for (const o of merged.orders) printed.add(o.id); // lo que ya estaba en cocina no se reimprime
      await storage.put('__printed', [...printed].slice(-500));
      room.broadcast();
      log(`Alta en la nube: ${merged.orders.length} pedidos abiertos, ${merged.libro.cobros} cobros y ${invoices.length} facturas.`);
    });
    await storage.put('__adopted', Date.now());
    status.version++;
  }

  // Sube los días y los cortes que la nube no tiene, de poco en poco para no retrasar los
  // pedidos QR. Va antes que el estado, que lleva los totales con los que la web se compara.
  const LEDGER_CHARS = 4e5;
  async function pushLedger(hub) {
    if ((!ledger.compare && !ledger.pending.size) || Date.now() < ledger.waitUntil) return;
    const sent = [];
    try {
      if (ledger.compare) {
        const r = await hub('POST', 'libro', { indice: room.caja.indexOf() });
        ledger.old = r.status === 404; // la web publicada es anterior a los cortes de caja
        if (ledger.old) { ledger.waitUntil = Date.now() + 10 * 60000; return; }
        if (!r.ok) throw new Error(`nube ${r.status}`);
        for (const key of (await r.json()).faltan || []) ledger.pending.add(key);
        ledger.compare = false;
      }
      const values = {};
      for (let size = 0, keys = [...ledger.pending].sort().reverse(); keys.length && size < LEDGER_CHARS && sent.length < 60;) {
        const key = keys.shift(), value = await storage.get(key);
        ledger.pending.delete(key); // si cambia mientras se sube, vuelve a quedar pendiente
        if (value) { values[key] = value; sent.push(key); size += JSON.stringify(value).length; }
      }
      if (!sent.length) return;
      const r = await hub('PUT', 'libro', { claves: values });
      if (!r.ok) throw new Error(`nube ${r.status}`);
      ledger.error = '';
      await checkLedger((await r.json()).libro);
    } catch (error) {
      for (const key of sent) ledger.pending.add(key);
      Object.assign(ledger, { error: error.message, waitUntil: Date.now() + 60000 });
    }
  }
  // La nube responde con sus totales: si con todo subido no coinciden, se compara día a día.
  async function checkLedger(theirs) {
    if (!theirs) return;
    const mine = room.caja.totals(), same = ['cobros', 'total', 'cortes'].every(k => mine[k] === theirs[k]);
    if (JSON.stringify(status.ledger) !== JSON.stringify(theirs)) { status.ledger = theirs; await storage.put('__nube', theirs); }
    if (!same && !ledger.pending.size && Date.now() > ledger.compareAt) Object.assign(ledger, { compare: true, compareAt: Date.now() + 3600000 });
  }
  // Lo que ve la pantalla de ventas en el local: si la web ya lo tiene todo.
  room.caja.cloud = () => {
    if (!config.cloudUrl || !config.hubSecret) return { nube: false };
    const mine = room.caja.totals(), theirs = status.ledger;
    return { nube: true, conectada: status.cloud.online, visto: status.cloud.lastSyncAt, webAntigua: ledger.old, error: ledger.error, ...(theirs && !ledger.old ? { faltan: mine.cobros - theirs.cobros, importe: (mine.total - theirs.total) / 100, cortes: mine.cortes - theirs.cortes } : {}) };
  };

  let syncing = false;
  async function syncOnce() {
    if (!config.cloudUrl || !config.hubSecret || syncing) return;
    syncing = true;
    try {
      // Admite https://usuario:clave@host para nubes protegidas con contraseña (staging).
      // Una dirección mal escrita no debe tumbar el servidor: se queda como error de la nube.
      let cloud;
      try { cloud = new URL(normalizeCloudUrl(config.cloudUrl)); } catch (_) { throw new Error('la dirección de la nube no es válida (revisa Conexión con la nube)'); }
      const auth = cloud.username ? 'Basic ' + Buffer.from(`${safeDecode(cloud.username)}:${safeDecode(cloud.password)}`).toString('base64') : '';
      cloud.username = ''; cloud.password = '';
      const base = cloud.toString().replace(/\/$/, ''), q = `shop=${encodeURIComponent(config.shop)}`, headers = { 'x-kouzina-hub': config.hubSecret, 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) };
      const hub = (method, route, body, more = '') => cloudFetch(`${base}/api/hub/${route}?${q}${more}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(route === 'inbox' ? 8000 : route === 'libro' ? 30000 : 15000) });
      if (!(await storage.get('__adopted'))) await adoptCloud(hub);
      const inboxRes = await hub('GET', 'inbox');
      if (!inboxRes.ok) throw new Error(`nube ${inboxRes.status}`);
      const { items = [] } = await inboxRes.json();
      const ack = [];
      for (const item of items) { const { res } = await applyAction(item.action); ack.push(item.id); if (!res.ok) log(`Acción de la nube rechazada (${item.action?.type})`); }
      status.cloud.pulled += items.length;
      await pushLedger(hub);
      if (ack.length || status.pushedVersion !== status.version) {
        const version = status.version;
        const saved = await hub('PUT', 'snapshot', { state: room.state, ack, hub: { version: VERSION, at: Date.now() } });
        if (!saved.ok) throw new Error(`nube ${saved.status}`);
        status.pushedVersion = version;
        await checkLedger((await saved.json().catch(() => ({}))).libro);
      }
      Object.assign(status.cloud, { online: true, lastSyncAt: Date.now(), lastError: '' });
      // Vuelve internet: reanudar la remisión a la AEAT si hay cola.
      if (room.state.vfQueue?.length) await room.scheduleSubmission();
    } catch (error) {
      Object.assign(status.cloud, { online: false, lastError: error.message });
    } finally { syncing = false; }
  }
  const syncTimer = setInterval(syncOnce, Number(config.syncIntervalMs) || 5000); syncTimer.unref?.();

  const publicCloudUrl = () => config.cloudUrl ? publicCloudUrlOf(config.cloudUrl) : '';
  // Datos que este ordenador tenía con otro identificador y que no se sabe si son de
  // este restaurante: se pueden traer mientras el local nuevo esté sin estrenar.
  const shopsDir = path.dirname(dataDir);
  const canImport = () => Boolean(perfil && config.anterior && !hasActivity(room.state));
  async function importPrevious() {
    importShop(shopsDir, config.anterior, path.basename(dataDir));
    room.state = await storage.get('state');
    fill(room.state);
    await storage.put('state', room.state);
    await room.link?.load?.();
    await room.caja.load();
    ledger.compare = true;
    for (const o of room.state.orders || []) printed.add(o.id); // no se reimprime lo que ya estaba en cocina
    await storage.put('__printed', [...printed].slice(-500));
    delete config.anterior;
    const saved = readSaved(); if (saved.local) { delete saved.local.anterior; writeSaved(saved); }
    status.version++;
    room.broadcast();
  }
  // --- HTTP -----------------------------------------------------------------
  const bridge = createBridgeServer({ token: config.token, allowedOrigins: config.allowedOrigins || [], listPrinters, scan, send: printNetwork, sendToSystem: printSystem });
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
  const jsonReply = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readBody = async req => { let raw = ''; for await (const c of req) { raw += c; if (raw.length > 2e6) throw new Error('demasiado grande'); } return raw; };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    try {
      if (['/status', '/print', '/printers', '/scan'].includes(url.pathname) || (req.method === 'OPTIONS' && !url.pathname.startsWith('/api/'))) return bridge.emit('request', req, res);
      if (url.pathname === '/api/hub/info') return jsonReply(res, 200, { hub: true, version: VERSION, build: process.env.KOUZINA_BUILD || '', bridgeVersion: BRIDGE_VERSION, shop: config.shop, cliente: perfil?.id || '', nombre: perfil?.nombre || '', anterior: canImport() ? previousShop(shopsDir, config.anterior, isDemo) : null, cloudUrl: publicCloudUrl(), cloud: status.cloud, printer: printerInfo(), aeat: { queue: room.state.vfQueue?.length || 0, certificate: Boolean(env.AEAT_CERT), lastError: room.state.vfFlow?.lastError || '' }, lan: await lanForPhones(), port: config.port });
      if (url.pathname === '/api/hub/hardware') {
        if (req.method === 'PUT') { const list = JSON.parse(await readBody(req)); if (!Array.isArray(list)) return jsonReply(res, 400, { error: 'formato no válido' }); saveHardware(list.slice(0, 10)); joinOffSubnetPrinters(); return jsonReply(res, 200, { ok: true, hardware: loadHardware() }); }
        
        return jsonReply(res, 200, { hardware: loadHardware() });
      }
      if (url.pathname === '/api/hub/config') {
        // Solo desde el propio ordenador del local: contiene el secreto de la nube.
        if (!isLoopback(req)) return jsonReply(res, 403, { error: 'Configúralo desde el ordenador donde está instalado el servidor.' });
        const saved = readSaved();
        if (req.method === 'PUT') {
          const patch = JSON.parse(await readBody(req));
          const local = { ...(saved.local || {}) };
          if (typeof patch.shop === 'string' && /^[a-z0-9-]{1,60}$/.test(patch.shop)) local.shop = patch.shop;
          if (typeof patch.cloudUrl === 'string') local.cloudUrl = patch.cloudUrl.trim();
          if (typeof patch.hubSecret === 'string' && patch.hubSecret.trim()) local.hubSecret = patch.hubSecret.trim();
          if (patch.producer && typeof patch.producer === 'object') local.producer = { nif: String(patch.producer.nif || '').toUpperCase(), name: String(patch.producer.name || '') };
          if (patch.aeat && typeof patch.aeat === 'object') local.aeat = { pfxPath: String(patch.aeat.pfxPath || ''), passphrase: String(patch.aeat.passphrase ?? local.aeat?.passphrase ?? ''), certType: patch.aeat.certType === 'sello' ? 'sello' : '' };
          writeSaved({ ...saved, local });
          Object.assign(config, local);
          return jsonReply(res, 200, { ok: true, restartNeeded: true });
        }
        const l = saved.local || {};
        return jsonReply(res, 200, { shop: l.shop || config.shop, cloudUrl: l.cloudUrl || config.cloudUrl || '', hubSecretSet: Boolean(l.hubSecret || config.hubSecret), producer: l.producer?.nif || l.producer?.name ? l.producer : config.producer || {}, aeat: { pfxPath: l.aeat?.pfxPath || '', certType: l.aeat?.certType || '' } });
      }
      if (url.pathname === '/api/hub/join-network' && req.method === 'POST') {
        // El aviso de permisos sale en la pantalla del servidor: solo desde ese ordenador.
        if (!isLoopback(req)) return jsonReply(res, 403, { error: 'hazlo desde el ordenador donde está instalado Kouzina Local' });
        let body = {}; try { body = JSON.parse(await readBody(req) || '{}'); } catch (_) {}
        const st = loadHardware().find(s => s.id === body.station) || loadHardware().find(s => s?.enabled && s.connection === 'network' && offSubnet(s.address));
        if (!st?.address) return jsonReply(res, 400, { error: 'no hay ninguna impresora de red configurada' });
        const r = await joinPrinterNet(st.address, { force: true });
        return jsonReply(res, r.ok ? 200 : 502, r);
      }
      if (url.pathname === '/api/hub/import' && req.method === 'POST') {
        if (!isLoopback(req)) return jsonReply(res, 403, { error: 'hazlo desde el ordenador donde está instalado Kouzina Local' });
        if (!canImport()) return jsonReply(res, 409, { error: 'este local ya tiene pedidos o cobros: traer otros datos los mezclaría' });
        await importPrevious();
        return jsonReply(res, 200, { ok: true });
      }
      if (url.pathname === '/api/hub/printers') return jsonReply(res, 200, { printers: await listPrinters() });
      if (url.pathname === '/api/hub/scan') return jsonReply(res, 200, { printers: await scan() });
      if (url.pathname === '/api/hub/sync' && req.method === 'POST') { await syncOnce(); return jsonReply(res, 200, { cloud: status.cloud }); }
      if (url.pathname === '/api/print' && req.method === 'POST') {
        const job = JSON.parse(await readBody(req));
        const payload = job.drawer ? Escpos.drawerKickBytes() : job.data ? Buffer.from(String(job.data), 'base64') : job.ticket;
        if (!payload) return jsonReply(res, 400, { error: 'nada que imprimir' });
        const r = await printToStation(String(job.station || ''), payload);
        return jsonReply(res, r.ok ? 200 : 502, r);
      }
      if (url.pathname === '/api/hub/print-again' && req.method === 'POST') {
        if (JSON.parse(await readBody(req) || '{}').descartar) { unprinted.length = 0; tellPrinter(); return jsonReply(res, 200, { ok: true, printer: printerInfo() }); }
        const r = await printAgain();
        return jsonReply(res, r.ok ? 200 : 502, { ...r, printer: printerInfo() });
      }
      if (url.pathname === '/api/action' && req.method === 'POST') {
        let action; try { action = JSON.parse(await readBody(req)); } catch (_) { return jsonReply(res, 400, { error: 'Invalid JSON' }); }
        const { res: r, body } = await applyAction(action);
        return jsonReply(res, r.status, body);
      }
      // Tarjeta de fidelidad: vive en la nube (Wallet necesita HTTPS público). Las tablets del
      // local la usan a través de este servidor para no depender de CORS.
      if (url.pathname.startsWith('/api/loyalty/')) {
        const cloud = publicCloudUrl();
        if (!cloud) return jsonReply(res, 503, { error: 'La tarjeta de fidelidad necesita la nube configurada.' });
        let body; if (!['GET', 'HEAD'].includes(req.method)) { const parts = []; let size = 0; for await (const c of req) { size += c.length; if (size > 3e6) throw new Error('demasiado grande'); parts.push(c); } body = Buffer.concat(parts); }
        const headers = {}; for (const h of ['content-type', 'x-loyalty-pin']) if (req.headers[h]) headers[h] = req.headers[h];
        // Nube protegida con contraseña (staging): sellar, canjear y Marketing la necesitan.
        if (config.hubSecret) headers['x-kouzina-hub'] = config.hubSecret;
        try { const c = new URL(normalizeCloudUrl(config.cloudUrl)); if (c.username) headers.authorization = 'Basic ' + Buffer.from(`${safeDecode(c.username)}:${safeDecode(c.password)}`).toString('base64'); } catch (_) {}
        const r = await cloudFetch(new URL(url.pathname + url.search, cloud).toString(), { method: req.method, headers, body, signal: AbortSignal.timeout(20000) });
        if (r.status === 401 && r.headers.get('www-authenticate')) return jsonReply(res, 502, { error: headers.authorization ? 'La nube rechazó el usuario y la contraseña de staging. Revisa la dirección de la nube en Kouzina Local.' : 'La nube pide usuario y contraseña. En Kouzina Local pon la dirección de la nube como https://usuario:contraseña@…' });
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' });
        return res.end(Buffer.from(await r.arrayBuffer()));
      }
      if (url.pathname.startsWith('/api/')) {
        const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req);
        const r = await room.fetch(new Request(`http://local${url.pathname}${url.search}`, { method: req.method, body, headers: { 'x-reservas-pin': String(req.headers['x-reservas-pin'] || '') } }));
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': 'no-store' });
        return res.end(Buffer.from(await r.arrayBuffer()));
      }
      // Fotos y vídeos de la carta: viven en R2 en la nube. Con internet se redirige allí;
      // sin internet la carta se muestra sin ellos.
      if (url.pathname.startsWith('/media/')) {
        const cloud = publicCloudUrl();
        if (!cloud) { res.writeHead(404); return res.end('Sin nube configurada'); }
        res.writeHead(302, { location: new URL(url.pathname, cloud).href, 'cache-control': 'no-store' }); return res.end();
      }
      // Archivos de la app. Siempre se abre el local de este servidor, también desde un
      // enlace o un icono guardado cuando tenía otro identificador (p. ej. «el-rincon»).
      if (url.pathname === '/' && url.searchParams.get('shop') !== config.shop) { url.searchParams.set('shop', config.shop); res.writeHead(302, { location: `/${url.search}`, 'cache-control': 'no-store' }); return res.end(); }
      let rel = decodeURIComponent(url.pathname); if (rel === '/' || !path.extname(rel)) rel = '/index.html';
      const file = path.join(APP_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
      if (!file.startsWith(APP_DIR) || !fs.existsSync(file)) { res.writeHead(404); return res.end('No encontrado'); }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': rel === '/sw.js' ? 'no-cache' : 'no-cache' });
      fs.createReadStream(file).pipe(res);
    } catch (error) {
      jsonReply(res, 500, { error: error.message });
    }
  });
  server.on('upgrade', (req, socket) => {
    if (!req.url.startsWith('/api/realtime')) return socket.destroy();
    upgradeWebSocket(req, socket, sockets, client => client.send(JSON.stringify({ type: 'state', state: room.state })));
  });
  server.on('close', () => clearInterval(syncTimer));
  return { server, room, status, syncOnce, applyAction, printToStation, storage, saveHardware, loadHardware, joinOffSubnetPrinters };
}

// «kh.quailabs.tech» o «usuario:clave@kh.quailabs.tech» sin https:// también valen.
export function normalizeCloudUrl(raw) {
  const v = String(raw || '').trim();
  return !v || /^https?:\/\//i.test(v) ? v : `https://${v}`;
}
function safeDecode(v) { try { return decodeURIComponent(v); } catch (_) { return v; } }
function publicCloudUrlOf(raw) { try { const u = new URL(normalizeCloudUrl(raw)); u.username = ''; u.password = ''; return u.toString().replace(/\/$/, ''); } catch (_) { return ''; } }

export function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal && isPrivateIPv4(i.address)).map(i => i.address);
}
// La dirección con la que este ordenador sale hacia el router ('' si no hay router). No envía nada:
// solo pregunta al sistema qué camino usaría.
export function routeAddress() {
  const socket = dgram.createSocket('udp4');
  return new Promise(resolve => {
    socket.once('error', () => resolve(''));
    socket.connect(53, '1.1.1.1', error => resolve(error ? '' : socket.address().address));
  }).finally(() => { try { socket.close(); } catch (_) {} });
}
// Con la red de la impresora, una VPN o Docker hay varias direcciones, y a los móviles solo les
// sirve la del router: va la primera.
export async function lanForPhones(all = lanAddresses(), main = null) {
  main ??= await routeAddress();
  return all.includes(main) ? [main, ...all.filter(ip => ip !== main)] : all;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
// Punto de entrada. Exportado para el .exe de Windows, que carga este módulo
// con require() (por eso aquí no hay await de primer nivel).
export async function main(argv = process.argv) {
  if (argv.includes('--show-token')) { console.log(loadOrCreateConfig().token); return null; }
  if (argv.includes('--show-urls')) {
    const c = loadOrCreateConfig(), port = Number(process.env.KOUZINA_BRIDGE_PORT || c.local?.port || c.port || 9101);
    const ips = await lanForPhones();
    for (const ip of ips) console.log(`   http://${ip}:${port}`);
    if (!ips.length) console.log('   (no se detecta red local: conecta este ordenador al router o al wifi del local)');
    return null;
  }
  // Un fallo puntual (red, impresora, nube) se anota y el servidor sigue en marcha.
  process.on('unhandledRejection', error => console.error('Error no controlado:', error?.stack || error));
  const shopsDir = process.env.KOUZINA_DATA_DIR ? path.dirname(process.env.KOUZINA_DATA_DIR) : path.join(os.homedir(), '.kouzina-local');
  const { config, save, changed } = resolveConfig(loadOrCreateConfig(), PERFIL, shopsDir);
  const dataDir = process.env.KOUZINA_DATA_DIR || path.join(shopsDir, config.shop);
  if (save) {
    if (changed.importFrom) {
      importShop(shopsDir, changed.importFrom, config.shop);
      console.log(`Este ordenador ya tenía los datos de ${PERFIL.nombre} como «${changed.importFrom}»: se han traído (carta, mesas, cobros y facturas). Los originales siguen en ${path.join(shopsDir, changed.importFrom)}`);
    } else if (previousShop(shopsDir, save.local.anterior, (await loadDemo()).isDemo)) console.log(`Este ordenador tenía otro local, «${changed.previous}». Sus datos siguen en ${path.join(shopsDir, changed.previous)}`);
    if (!changed.same) forgetTicketBrand(shopsDir);
    writeSaved(save);
  }
  const { server, joinOffSubnetPrinters } = await createLocalServer({ config, dataDir });
  const host = process.env.KOUZINA_BRIDGE_HOST || '0.0.0.0';
  const port = Number(process.env.KOUZINA_BRIDGE_PORT || config.port);
  config.port = port;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  console.log(`${PERFIL ? `${PERFIL.nombre} · ` : ''}Kouzina Local ${VERSION}${process.env.KOUZINA_BUILD ? ` (compilación ${process.env.KOUZINA_BUILD})` : ''} · local "${config.shop}"`);
  console.log(`  En este ordenador:  http://127.0.0.1:${port}`);
  for (const ip of await lanForPhones()) console.log(`  Tablets y móviles:  http://${ip}:${port}`);
  console.log(`  Código de vinculación (Print Bridge): ${config.token}`);
  console.log(config.cloudUrl ? `  Sincroniza con: ${publicCloudUrlOf(config.cloudUrl)}` : '  Sin nube configurada: funciona solo en local.');
  joinOffSubnetPrinters();
  return { server, port };
}
if (isMain) main().catch(error => { console.error('Kouzina Local no pudo arrancar:', error.message); process.exit(1); });
