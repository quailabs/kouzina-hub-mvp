// VERI*FACTU · factura simplificada (F2), huella encadenada y QR
// ---------------------------------------------------------------
// Referencias (AEAT): RD 1007/2023, Orden HAC/1177/2024 y documentos técnicos
// "Detalle de las especificaciones técnicas para generación de la huella o
// hash" y "Características del QR y especificaciones del servicio de cotejo".
//
// Este módulo es puro y síncrono (sin E/S): el Durable Object lo llama dentro
// de su sección crítica para que la numeración y la cadena de huellas no
// puedan intercalarse entre dos cobros simultáneos.

export const SYSTEM_INFO = {
  name: 'Kouzina Hub',
  id: 'KH',            // IdSistemaInformatico (2 caracteres)
  version: '0.9.0',
  // NIF del productor: se rellena con el de QuAI Labs en la declaración responsable.
};

// --- SHA-256 síncrono (FIPS 180-4) --------------------------------------
const K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
export function sha256Hex(text) {
  const msg = new TextEncoder().encode(String(text));
  const bitLen = msg.length * 8;
  const padded = new Uint8Array(((msg.length + 9 + 63) >> 6) << 6);
  padded.set(msg); padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);
  const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const W = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i-15],7) ^ rotr(W[i-15],18) ^ (W[i-15] >>> 3);
      const s1 = rotr(W[i-2],17) ^ rotr(W[i-2],19) ^ (W[i-2] >>> 10);
      W[i] = (W[i-16] + s0 + W[i-7] + s1) >>> 0;
    }
    let [a,b,c,d,e,f,g,h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e,6) ^ rotr(e,11) ^ rotr(e,25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;
      const t2 = ((rotr(a,2) ^ rotr(a,13) ^ rotr(a,22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0]+=a; H[1]+=b; H[2]+=c; H[3]+=d; H[4]+=e; H[5]+=f; H[6]+=g; H[7]+=h;
  }
  return [...H].map(x => x.toString(16).padStart(8, '0')).join('').toUpperCase();
}

// --- Fechas en hora peninsular (Europe/Madrid) ---------------------------
function madridParts(ms) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offsetMin = Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
  return { ...parts, offsetMin };
}
export function fechaExpedicion(ms) { const p = madridParts(ms); return `${p.day}-${p.month}-${p.year}`; }
export function fechaHoraHuso(ms) {
  const p = madridParts(ms);
  const sign = p.offsetMin >= 0 ? '+' : '-', abs = Math.abs(p.offsetMin);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${sign}${String(Math.floor(abs/60)).padStart(2,'0')}:${String(abs%60).padStart(2,'0')}`;
}

export const amount = n => (Math.round(Number(n) * 100) / 100).toFixed(2);

// --- Huella del registro de alta ------------------------------------------
export function huellaAltaInput(r) {
  return `IDEmisorFactura=${r.nif.trim()}&NumSerieFactura=${r.numSerie.trim()}&FechaExpedicionFactura=${r.fecha}` +
    `&TipoFactura=${r.tipo}&CuotaTotal=${r.cuotaTotal}&ImporteTotal=${r.importeTotal}` +
    `&Huella=${r.huellaAnterior || ''}&FechaHoraHusoGenRegistro=${r.fechaHoraHuso}`;
}
export function huellaAlta(r) { return sha256Hex(huellaAltaInput(r)); }
export function huellaAnulacionInput(r) {
  return `IDEmisorFacturaAnulada=${r.nif.trim()}&NumSerieFacturaAnulada=${r.numSerie.trim()}&FechaExpedicionFacturaAnulada=${r.fecha}` +
    `&Huella=${r.huellaAnterior || ''}&FechaHoraHusoGenRegistro=${r.fechaHoraHuso}`;
}

// --- QR de cotejo ---------------------------------------------------------
// En la modalidad sin remisión (no VERI*FACTU) el QR apunta a ValidarQRNoVerifactu.
const QR_BASE = {
  pruebas: 'https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQR',
  produccion: 'https://www2.agenciatributaria.gob.es/wlpl/TIKE-CONT/ValidarQR'
};
export function qrUrl({ nif, numSerie, fecha, importeTotal, entorno, modo = 'verifactu' }) {
  const base = (QR_BASE[entorno] || QR_BASE.pruebas) + (modo === 'noverifactu' ? 'NoVerifactu' : '');
  return `${base}?nif=${encodeURIComponent(nif)}&numserie=${encodeURIComponent(numSerie)}&fecha=${fecha}&importe=${importeTotal}`;
}

// --- Validación de configuración fiscal -----------------------------------
const NIF_RE = /^[0-9A-Z][0-9]{7}[0-9A-Z]$/;
export function normalizeFiscal(input = {}, previous = {}) {
  const f = { ...defaultFiscal(), ...previous, ...input };
  f.nif = String(f.nif || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 9);
  f.legalName = String(f.legalName || '').trim().slice(0, 120);
  f.tradeName = String(f.tradeName || '').trim().slice(0, 120);
  f.address = String(f.address || '').trim().slice(0, 200);
  f.series = String(f.series || 'T').toUpperCase().replace(/[^0-9A-Z-]/g, '').slice(0, 10) || 'T';
  f.defaultVatRate = [0, 4, 5, 10, 21].includes(Number(f.defaultVatRate)) ? Number(f.defaultVatRate) : 10;
  f.entorno = f.entorno === 'produccion' ? 'produccion' : 'pruebas';
  f.enabled = f.enabled === true;
  f.mode = f.mode === 'noverifactu' ? 'noverifactu' : 'verifactu';
  return f;
}
// Destinatario de una factura completa (F1): NIF español (con su letra) o,
// para clientes extranjeros, documento del país (pasaporte, NIF-IVA…).
export const ID_TYPES = { '02': 'NIF-IVA (UE)', '03': 'Pasaporte', '04': 'Documento oficial del país', '06': 'Otro documento' };
export function normalizeCustomer(input) {
  if (!input || typeof input !== 'object') return { error: 'Faltan los datos del cliente' };
  const name = String(input.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  const address = String(input.address || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (!name) return { error: 'Falta el nombre o la razón social del cliente' };
  if (!address) return { error: 'Falta la dirección del cliente' };
  const country = String(input.country || 'ES').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) || 'ES';
  if (country === 'ES') {
    const nif = String(input.nif || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 9);
    if (!nifValid(nif)) return { error: 'El NIF del cliente no es válido (revisa la letra)' };
    return { customer: { name, address, country, nif } };
  }
  const idType = ID_TYPES[input.idType] ? input.idType : '03';
  const id = String(input.nif || input.id || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 20);
  if (id.length < 3) return { error: 'Falta el número de documento del cliente' };
  return { customer: { name, address, country, idType, id } };
}
export function defaultFiscal() {
  return { enabled:false, nif:'', legalName:'', tradeName:'', address:'', series:'T', defaultVatRate:10, entorno:'pruebas' };
}
// Comprueba la letra o dígito de control de DNI, NIE y NIF de entidades: un
// NIF con la letra mal hace que la AEAT rechace todos los registros.
export function nifValid(value) {
  const nif = String(value || '').toUpperCase();
  if (!NIF_RE.test(nif)) return false;
  const LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKE';
  if (/^[0-9]{8}[A-Z]$/.test(nif)) return LETTERS[Number(nif.slice(0, 8)) % 23] === nif[8];
  if (/^[XYZ][0-9]{7}[A-Z]$/.test(nif)) return LETTERS[Number('XYZ'.indexOf(nif[0]) + nif.slice(1, 8)) % 23] === nif[8];
  if (/^[KLM][0-9]{7}[A-Z]$/.test(nif)) return true; // NIF especiales: sin cálculo público fiable
  if (/^[ABCDEFGHJNPQRSUVW][0-9]{7}[0-9A-J]$/.test(nif)) {
    const d = nif.slice(1, 8).split('').map(Number);
    let sum = 0;
    d.forEach((n, i) => { if (i % 2) sum += n; else { const x = n * 2; sum += Math.floor(x / 10) + (x % 10); } });
    const control = (10 - (sum % 10)) % 10;
    return nif[8] === String(control) || nif[8] === 'JABCDEFGHI'[control];
  }
  return false;
}

export function fiscalProblems(f) {
  const problems = [];
  if (!nifValid(f.nif)) problems.push('NIF del emisor no válido (revisa la letra)');
  if (!f.legalName) problems.push('falta la razón social');
  return problems;
}

// --- Factura simplificada -------------------------------------------------
// Las líneas llegan con IVA incluido (así se cobran en hostelería). Se reparte
// el importe cobrado entre las líneas (descuentos o pagos previos) y se
// desglosa base y cuota por tipo de IVA, cuadrando al céntimo.
export function buildInvoiceLines(orders, total, vatRateFor) {
  const raw = orders.flatMap(order => (order.items || []).map(item => ({
    name: item.name, qty: Number(item.qty) || 1, gross: Number(item.lineTotal) || 0, vatRate: item.vatRate ?? vatRateFor(item.itemId)
  })));
  const gross = raw.reduce((s, l) => s + l.gross, 0);
  if (!raw.length || gross <= 0) return [{ name: 'Consumición', qty: 1, total: Number(amount(total)), vatRate: vatRateFor(null) }];
  let allocated = 0;
  return raw.map((l, i) => {
    const t = i === raw.length - 1 ? Number(amount(total - allocated)) : Number(amount(l.gross * total / gross));
    allocated += t;
    return { name: l.name, qty: l.qty, total: t, vatRate: l.vatRate };
  });
}
export function vatBreakdown(lines) {
  const byRate = new Map();
  for (const l of lines) byRate.set(l.vatRate, (byRate.get(l.vatRate) || 0) + l.total);
  return [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, gross]) => {
    const base = Number(amount(gross / (1 + rate / 100)));
    return { vatRate: rate, base, cuota: Number(amount(gross - base)), total: Number(amount(gross)) };
  });
}

// prev: { huella, numSerie, fecha } del último registro, o null si es el primero.
// replaces: facturas simplificadas que sustituye (F3): [{ numSerie, fecha }].
export function createSimplifiedInvoice({ fiscal, number, now, lines, method, tableId, orderIds, discountPercent, prev, customer = null, series, replaces = null }) {
  const tipo = replaces?.length ? 'F3' : customer ? 'F1' : 'F2';
  series = series || fiscal.series;
  const year = madridParts(now).year;
  const numSerie = `${series}${year}-${String(number).padStart(6, '0')}`;
  const fecha = fechaExpedicion(now);
  const desglose = vatBreakdown(lines);
  const cuotaTotal = amount(desglose.reduce((s, d) => s + d.cuota, 0));
  const importeTotal = amount(desglose.reduce((s, d) => s + d.total, 0));
  const ts = fechaHoraHuso(now);
  const record = { nif: fiscal.nif, numSerie, fecha, tipo, cuotaTotal, importeTotal, huellaAnterior: prev?.huella || '', fechaHoraHuso: ts };
  return {
    id: numSerie, numSerie, series, number, year, issuedAt: now, fecha, tipo, ...(customer ? { customer } : {}), ...(replaces?.length ? { replaces: replaces.map(r => ({ numSerie: r.numSerie, fecha: r.fecha })) } : {}),
    emisor: { nif: fiscal.nif, legalName: fiscal.legalName, tradeName: fiscal.tradeName, address: fiscal.address },
    lines, desglose, cuotaTotal: Number(cuotaTotal), importeTotal: Number(importeTotal),
    method: String(method || '').slice(0, 40), tableId, orderIds, discountPercent: Number(discountPercent) || 0,
    verifactu: {
      tipoRegistro: 'alta', fechaHoraHusoGenRegistro: ts, primerRegistro: !prev,
      registroAnterior: prev ? { numSerie: prev.numSerie, fecha: prev.fecha, huella: prev.huella } : null,
      huella: huellaAlta(record), entorno: fiscal.entorno, modo: fiscal.mode === 'noverifactu' ? 'noverifactu' : 'verifactu',
      qr: qrUrl({ nif: fiscal.nif, numSerie, fecha, importeTotal, entorno: fiscal.entorno, modo: fiscal.mode }),
      estado: fiscal.mode === 'noverifactu' ? 'sin_firmar' : 'pendiente', intentos: 0, sistema: { ...SYSTEM_INFO }
    }
  };
}

// Comprueba que una secuencia de facturas forma una cadena íntegra.
export function verifyChain(invoices) {
  let prev = null;
  for (const inv of invoices) {
    const v = inv.verifactu;
    const expected = huellaAlta({ nif: inv.emisor.nif, numSerie: inv.numSerie, fecha: inv.fecha, tipo: inv.tipo, cuotaTotal: amount(inv.cuotaTotal), importeTotal: amount(inv.importeTotal), huellaAnterior: prev?.verifactu.huella || '', fechaHoraHuso: v.fechaHoraHusoGenRegistro });
    if (expected !== v.huella) return { ok: false, at: inv.numSerie };
    prev = inv;
  }
  return { ok: true, count: invoices.length };
}
