// Kouzina Hub · tiques ESC/POS
// Módulo compartido entre el navegador (window.KouzinaEscpos) y el servidor
// local en Node (require), para que un tique salga idéntico se imprima desde
// donde se imprima.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KouzinaEscpos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const ESC = 0x1b, GS = 0x1d;
  const currency = new Intl.NumberFormat('es-ES', { style:'currency', currency:'EUR' });
  const money = value => currency.format(Number(value || 0));

  // Tablas de caracteres: CP858 (Epson y la mayoría de clones: ESC t 19, igual
  // que CP850 pero con € en 0xD5) y WPC1252 (ESC t 16, € en 0x80). "ascii"
  // queda como último recurso para impresoras sin página de códigos fiable.
  const CODEPAGES = {
    cp858: { select:19, map:{ 'Ç':0x80,'ü':0x81,'é':0x82,'â':0x83,'ä':0x84,'à':0x85,'ç':0x87,'ê':0x88,'ë':0x89,'è':0x8a,'ï':0x8b,'î':0x8c,'Ä':0x8e,'É':0x90,'ô':0x93,'ö':0x94,'ò':0x95,'û':0x96,'ù':0x97,'Ö':0x99,'Ü':0x9a,'×':0x9e,'á':0xa0,'í':0xa1,'ó':0xa2,'ú':0xa3,'ñ':0xa4,'Ñ':0xa5,'ª':0xa6,'º':0xa7,'¿':0xa8,'¡':0xad,'Á':0xb5,'Â':0xb6,'À':0xb7,'€':0xd5,'Í':0xd6,'Ó':0xe0,'Ú':0xe9,'°':0xf8,'·':0xfa } },
    wpc1252: { select:16, map:{ '€':0x80 } }
  };
  function foldAscii(text) {
    return String(text || '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/€/g, 'EUR').replace(/[·•]/g, '-').replace(/[×]/g, 'x')
      .replace(/[^\x00-\x7E]/g, '?');
  }
  // Impresoras chinas con el modo chino fijo en memoria (no hacen caso a FS .):
  // se imprime en GBK, que tiene las vocales con tilde en minúscula y el €.
  // Ocupan dos columnas; el resto se escribe sin tilde.
  const GBK = { 'á':[0xa8,0xa2],'é':[0xa8,0xa6],'í':[0xa8,0xaa],'ó':[0xa8,0xae],'ú':[0xa8,0xb2],'ü':[0xa8,0xb9],'à':[0xa8,0xa4],'è':[0xa8,0xa8],'ì':[0xa8,0xac],'ò':[0xa8,0xb0],'ù':[0xa8,0xb4],'€':[0xa2,0xe3],'·':[0xa1,0xa4] };
  let wideMode = false; // columnas de más en modo GBK, para alinear las tablas
  const cols = text => { const t = String(text); if (!wideMode) return t.length; let n = 0; for (const ch of t.normalize('NFC')) n += GBK[ch] ? 2 : 1; return n; };
  function encodeText(text, codepage) {
    const clean = String(text || '').replace(/[  ]/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/•/g, '·');
    if (codepage === 'gbk') {
      const out = [];
      for (const ch of clean.normalize('NFC')) out.push(...(GBK[ch] || [...new TextEncoder().encode(ch.codePointAt(0) < 0x80 ? ch : foldAscii(ch))]));
      return out;
    }
    const table = CODEPAGES[codepage];
    if (!table) return [...new TextEncoder().encode(foldAscii(clean))];
    const out = [];
    for (const ch of clean.normalize('NFC')) {
      const code = ch.codePointAt(0);
      if (code < 0x80) out.push(code);
      else if (table.map[ch] != null) out.push(table.map[ch]);
      else if (codepage === 'wpc1252' && code <= 0xff) out.push(code);
      else out.push(...new TextEncoder().encode(foldAscii(ch)));
    }
    return out;
  }
  function selectCodepage(codepage) {
    const table = CODEPAGES[codepage];
    return table ? [ESC, 0x74, table.select] : [];
  }
  // Un "tique" es una descripción neutra; se convierte en bytes al enviarlo,
  // con la página de códigos y el ancho de la estación de destino.
  // Números como en los tiques de bar: 12,50 (el símbolo va en el total).
  const num = value => Number(value || 0).toFixed(2).replace('.', ',');
  const padR = (text, n) => { const t = String(text); return t + ' '.repeat(Math.max(0, n - cols(t))); };
  const padL = (text, n) => { const t = String(text); return ' '.repeat(Math.max(0, n - cols(t))) + t; };
  // Tabla Producto · Ud. · PVP · Importe ajustada al ancho del papel. Los
  // nombres largos siguen en la línea de abajo, sin cortar las columnas.
  function tableLines(rows, width = 48) {
    const w = Number(width) >= 40 ? Number(width) : 32;
    const [q, p, t] = w >= 40 ? [5, 9, 10] : [3, 7, 8];
    const n = w - q - p - t;
    const out = [padR('Producto', n) + padL('Ud.', q) + padL('PVP', p) + padL('Importe', t)];
    for (const row of rows || []) {
      const qty = Number(row.qty) || 1;
      const words = String(row.name || '').split(/\s+/);
      const chunks = []; let cur = '';
      for (const word of words) {
        if (cols(cur ? cur + ' ' + word : word) <= n - 1) cur = cur ? cur + ' ' + word : word;
        else { if (cur) chunks.push(cur); cur = word.slice(0, n - 1); }
      }
      chunks.push(cur);
      out.push(padR(chunks[0], n) + padL(qty, q) + padL(num(row.total / qty), p) + padL(num(row.total), t));
      for (const extra of chunks.slice(1)) out.push('  ' + extra);
    }
    return out;
  }
  // Resumen en dos columnas: 'Título', ['Concepto', 'importe'], ['Concepto', 'importe', true]
  // en negrita, y null para una raya. Devuelve [texto, negrita] por línea de papel.
  function rowLines(rows, width = 48) {
    const w = Number(width) >= 40 ? Number(width) : 32, out = [];
    for (const row of rows || []) {
      if (!row) { out.push(['-'.repeat(w), false]); continue; }
      const [left, right = '', bold = false] = Array.isArray(row) ? row : [row, '', true];
      const room = right === '' ? w : w - cols(right) - 1, chunks = []; let cur = '';
      for (const word of String(left).split(/\s+/)) {
        if (cols(cur ? `${cur} ${word}` : word) <= room) cur = cur ? `${cur} ${word}` : word;
        else { if (cur) chunks.push(cur); cur = word.slice(0, room); }
      }
      chunks.push(cur);
      out.push([right === '' ? chunks[0] : padR(chunks[0], w - cols(right)) + right, bold]);
      for (const extra of chunks.slice(1)) out.push([`  ${extra}`, bold]);
    }
    return out;
  }
  // Desglose de IVA: base, tipo y cuota por tipo, y los totales.
  function vatLines(vat, width = 48) {
    const w = Number(width) >= 40 ? Number(width) : 32;
    const c = Math.floor(w / 3);
    const out = [padL('Base imp.', c) + padL('IVA', c) + padL('Cuota', w - 2 * c)];
    for (const v of vat || []) out.push(padL(num(v.base), c) + padL(`${num(v.rate)} %`, c) + padL(num(v.cuota), w - 2 * c));
    const base = (vat || []).reduce((sum, v) => sum + Number(v.base || 0), 0);
    const cuota = (vat || []).reduce((sum, v) => sum + Number(v.cuota || 0), 0);
    out.push(padR('Total base', w - 12) + padL(num(base), 12));
    out.push(padR('Total IVA', w - 12) + padL(num(cuota), 12));
    return out;
  }
  // Logo en mapa de bits (1 bit por punto, filas de ancho múltiplo de 8),
  // con GS v 0 en bloques de 128 filas para no pasar el búfer de la impresora.
  function logoBytes(logo) {
    if (!logo?.data || !logo.width || !logo.height) return [];
    const raw = typeof atob === 'function' ? Uint8Array.from(atob(logo.data), ch => ch.charCodeAt(0)) : Uint8Array.from(Buffer.from(logo.data, 'base64'));
    const bpr = Math.ceil(logo.width / 8);
    if (raw.length < bpr * logo.height) return [];
    const out = [ESC, 0x61, 0x01];
    for (let y = 0; y < logo.height; y += 128) {
      const h = Math.min(128, logo.height - y);
      out.push(GS, 0x76, 0x30, 0x00, bpr & 0xff, bpr >> 8, h & 0xff, h >> 8, ...raw.subarray(y * bpr, (y + h) * bpr));
    }
    out.push(0x0a, ESC, 0x61, 0x00);
    return out;
  }
  // Un "tique" es una descripción neutra; se convierte en bytes al enviarlo,
  // con la página de códigos, el ancho y el logo de la estación de destino.
  function buildTicketBytes({ header, subheader, lines, total, footer, preLines, qr, table, rows, vat, bigTotal, logo, title, note, bigLines }, options = {}) {
    const codepage = options.codepage || 'cp858';
    const width = Number(options.width) || 32;
    const line = text => [...encodeText(text, codepage), 0x0a];
    // Las líneas largas (dirección, razón social) se parten por palabras.
    const wrapped = text => {
      const out = []; let cur = '';
      for (const word of String(text ?? '').split(/\s+/)) {
        const next = cur ? `${cur} ${word}` : word;
        if (cols(next) <= width) cur = next;
        else { if (cur) out.push(cur); cur = word; while (cur.length > width) { out.push(cur.slice(0, width)); cur = cur.slice(width); } }
      }
      out.push(cur);
      return out.flatMap(l => line(l));
    };
    // FS . desactiva el modo de caracteres chinos que traen de fábrica muchas
    // impresoras (Premier, Xprinter…): sin esto, "é" se come la letra siguiente
    // y salen caracteres chinos. En las Epson sin kanji se ignora.
    // En modo GBK se activa el modo chino (FS &) en lugar de desactivarlo.
    const bytes = [ESC, 0x40, ...(codepage === 'gbk' ? [0x1c, 0x26] : [0x1c, 0x2e]), ...selectCodepage(codepage)];
    wideMode = codepage === 'gbk';
    if (logo && options.logo) bytes.push(...logoBytes(options.logo));
    bytes.push(ESC, 0x61, 0x01, ESC, 0x45, 0x01);
    if (bigTotal) bytes.push(GS, 0x21, 0x01);
    bytes.push(...line(header));
    if (bigTotal) bytes.push(GS, 0x21, 0x00);
    bytes.push(ESC, 0x45, 0x00);
    if (subheader) for (const sub of [].concat(subheader)) bytes.push(...wrapped(sub));
    // Comanda: la mesa en grande y subrayada, y el aviso ("MARCHAR YA").
    if (title) bytes.push(0x0a, ESC, 0x45, 0x01, ESC, 0x2d, 0x02, GS, 0x21, 0x22, ...line(title), GS, 0x21, 0x00, ESC, 0x2d, 0x00, ESC, 0x45, 0x00);
    if (note) bytes.push(0x0a, ESC, 0x45, 0x01, ESC, 0x2d, 0x02, GS, 0x21, 0x11, ...line(note), GS, 0x21, 0x00, ESC, 0x2d, 0x00, ESC, 0x45, 0x00);
    bytes.push(ESC, 0x61, 0x00);
    if (preLines?.length) bytes.push(0x0a);
    for (const pre of preLines || []) bytes.push(...wrapped(pre));
    if (!bigLines) bytes.push(...line('-'.repeat(width)));
    if (table) {
      const [head, ...body] = tableLines(table, width);
      bytes.push(ESC, 0x45, 0x01, ...line(head), ESC, 0x45, 0x00);
      for (const row of body) bytes.push(...line(row));
    }
    for (const [row, bold] of rowLines(rows, width)) bytes.push(...(bold ? [ESC, 0x45, 0x01, ...line(row), ESC, 0x45, 0x00] : line(row)));
    if (bigLines) {
      // Productos en letra grande para leerlos de un vistazo en cocina.
      bytes.push(0x0a, GS, 0x21, width >= 40 ? 0x11 : 0x01);
      for (const item of lines || []) bytes.push(...line(item), 0x0a);
      bytes.push(GS, 0x21, 0x00);
      bytes.push(0x0a, 0x0a, 0x0a, GS, 0x56, 0x42, 0x00);
      wideMode = false;
      return new Uint8Array(bytes);
    }
    for (const item of lines || []) bytes.push(...line(item));
    bytes.push(...line('-'.repeat(width)));
    if (vat?.length) { for (const row of vatLines(vat, width)) bytes.push(...line(row)); bytes.push(...line('-'.repeat(width))); }
    if (total != null && bigTotal) {
      bytes.push(ESC, 0x61, 0x02, ESC, 0x45, 0x01, GS, 0x21, 0x11, ...line(`Total: ${money(total)}`), GS, 0x21, 0x00, ESC, 0x45, 0x00, ESC, 0x61, 0x00);
    } else if (total != null) { bytes.push(ESC, 0x45, 0x01); bytes.push(...line(`TOTAL: ${money(total)}`)); bytes.push(ESC, 0x45, 0x00); }
    if (qr) { bytes.push(ESC, 0x61, 0x01, ...line('QR tributario:'), ...qrBytes(qr), 0x0a, ESC, 0x61, 0x00); }
    if (footer) { bytes.push(0x0a, ESC, 0x61, 0x01); for (const foot of [].concat(footer)) bytes.push(...wrapped(foot)); bytes.push(ESC, 0x61, 0x00); }
    bytes.push(0x0a, 0x0a, 0x0a);
    bytes.push(GS, 0x56, 0x42, 0x00); // GS V B 0 · corte con avance
    wideMode = false;
    return new Uint8Array(bytes);
  }
  // Código QR nativo ESC/POS (GS ( k, modelo 2), soportado por Epson TM y la
  // mayoría de clones. Tamaño de módulo 5 ≈ 30-40 mm, dentro del rango que
  // exige la AEAT para el QR de VERI*FACTU.
  function qrBytes(text, moduleSize = 5) {
    const data = [...new TextEncoder().encode(String(text))];
    const len = data.length + 3;
    return [
      GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
      GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, moduleSize,
      GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31, // corrección de errores M
      GS, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30, ...data,
      GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30
    ];
  }
  // ESC p 0 25 250: pulso de ~50 ms en el pin 2 del conector DK (RJ11/RJ12)
  // de la impresora, que es como se abre casi cualquier cajón portamonedas.
  function drawerKickBytes() { return new Uint8Array([ESC, 0x40, ESC, 0x70, 0x00, 0x19, 0xfa]); }

  const areaOf = (tables, id) => (tables || []).find(t => t.id === id)?.area || '';
  const stamp = when => {
    const d = new Date(when || Date.now());
    const f = opts => d.toLocaleString('es-ES', { timeZone:'Europe/Madrid', ...opts });
    return `${f({ day:'2-digit', month:'2-digit', year:'numeric' })} - ${f({ hour:'2-digit', minute:'2-digit' })}`;
  };
  // Comanda de cocina: zona, hora, mesa en grande, aviso y productos grandes.
  function kitchenTicketBytes(order, { tables } = {}) {
    const takeaway = !order.tableId || order.tableId === 'Para recoger';
    const area = takeaway ? '' : areaOf(tables, order.tableId);
    return {
      header:area || (takeaway ? 'Para llevar' : 'Comanda'),
      subheader:[order.source === 'qr' ? 'Pedido por QR' : '', stamp(order.sentAt || order.createdAt), `Comanda ${String(order.id || '').slice(-6).toUpperCase()}`].filter(Boolean),
      title:takeaway ? (order.pickupCode ? `#${order.pickupCode}` : 'LLEVAR') : order.tableId,
      note:'MARCHAR YA',
      bigLines:true,
      lines:(order.items || []).flatMap(item => [`${item.qty}x ${item.name}`, ...(item.modifiers?.length ? [`   ${item.modifiers.map(m => m?.name || m).join(', ')}`] : []), ...(item.note ? [`   ${item.note}`] : [])]),
      total:null
    };
  }
  // Aviso a cocina de que algo que ya salió impreso no se prepara (lo canceló el cliente o el equipo).
  function cancelTicketBytes(voided, { tables } = {}) {
    const takeaway = !voided.tableId || voided.tableId === 'Para recoger';
    return {
      header:'ANULADO',
      subheader:[takeaway ? '' : areaOf(tables, voided.tableId), stamp(voided.at), `Comanda ${voided.comandas.map(c => String(c.id).slice(-6).toUpperCase()).join(', ')}`, voided.por === 'cliente' ? 'Lo ha cancelado el cliente' : ''].filter(Boolean),
      title:takeaway ? 'LLEVAR' : voided.tableId,
      note:'NO PREPARAR',
      bigLines:true,
      lines:voided.comandas.flatMap(c => c.items.map(i => `${i.qty}x ${i.name}`)),
      total:null
    };
  }
  // De lo anulado, lo que ya había salido impreso y todavía no se ha avisado. «printed» guarda
  // las comandas impresas; se marca aquí, así que cada aviso sale una sola vez.
  function takeCancelled(voids, printed) {
    const out = [];
    for (const v of [...(voids || [])].reverse()) {
      const comandas = (v.comandas || []).filter(c => printed.has(c.id) && !printed.has(`anulada:${c.id}`));
      for (const c of comandas) printed.add(`anulada:${c.id}`);
      if (comandas.length) out.push({ ...v, comandas });
    }
    return out;
  }
  function accountReceiptBytes(tableId, orders, total, tradeName) {
    return {
      header: tradeName || 'Kouzina Hub',
      subheader: `Mesa ${tableId} · ${new Date().toLocaleString('es-ES',{timeZone:'Europe/Madrid'})}`,
      lines: orders.flatMap(order => (order.items || []).map(item => `${item.qty} x ${item.name}  ${money(item.lineTotal || 0)}`)),
      total,
      footer: ['Cuenta provisional · no válida como factura', 'Gracias por su visita']
    };
  }

  // Leyendas del pie, editables por el Owner en la estación Caja. Sin texto
  // guardado se usa la de serie; con el campo vacío no se imprime nada.
  const DEFAULT_SALE_FOOTER = 'IVA incluido\nGracias, vuelvan pronto';
  const DEFAULT_ACCOUNT_FOOTER = 'Cuenta provisional\nNo válida como factura';
  const footerLines = (text, fallback) => String(text ?? fallback).split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 6).map(l => l.slice(0, 120));
  // Reparte el total cobrado (con descuento) entre las líneas, como la factura.
  function allocate(rows, total) {
    const gross = rows.reduce((sum, r) => sum + r.total, 0);
    if (!rows.length || gross <= 0) return [{ name:'Consumición', qty:1, total:Number(total || 0), vatRate:rows[0]?.vatRate }];
    if (Math.abs(gross - total) < 0.005) return rows;
    let done = 0;
    return rows.map((r, i) => { const t = i === rows.length - 1 ? Math.round((total - done) * 100) / 100 : Math.round(r.total * total / gross * 100) / 100; done += t; return { ...r, total:t }; });
  }
  function vatOf(rows) {
    const byRate = new Map();
    for (const r of rows) byRate.set(r.vatRate, (byRate.get(r.vatRate) || 0) + r.total);
    return [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([rate, gross]) => {
      const base = Math.round(gross / (1 + rate / 100) * 100) / 100;
      return { rate, base, cuota:Math.round((gross - base) * 100) / 100 };
    });
  }
  // Tique de caja al cobrar: logo, datos del local, mesa y forma de pago,
  // tabla de productos, desglose de IVA, total grande y despedida. Si el cobro
  // emitió factura simplificada, el mismo tique la incluye (número y QR).
  function saleReceipt({ sale = {}, invoice = null, fiscal = {}, menu = [], tables = [], footerText } = {}) {
    const e = invoice?.emisor || fiscal || {};
    const defaultRate = [0,4,5,10,21].includes(Number(fiscal.defaultVatRate)) ? Number(fiscal.defaultVatRate) : 10;
    const items = (menu || []).flatMap(cat => cat.items || []);
    const rateFor = id => { const found = items.find(item => item.id === id); return [0,4,5,10,21].includes(Number(found?.vatRate)) ? Number(found.vatRate) : defaultRate; };
    const total = Number(invoice ? invoice.importeTotal : sale.total) || 0;
    const rows = invoice
      ? invoice.lines.map(l => ({ name:l.name, qty:l.qty, total:Number(l.total), vatRate:l.vatRate }))
      : allocate((sale.items || []).map(i => ({ name:i.name, qty:i.qty, total:Number(i.lineTotal || 0), vatRate:rateFor(i.itemId) })), total);
    const vat = invoice ? invoice.desglose.map(d => ({ rate:d.vatRate, base:d.base, cuota:d.cuota })) : vatOf(rows);
    const when = new Date(invoice?.issuedAt || sale.paidAt || Date.now());
    const table = invoice?.tableId || sale.tableId;
    const c = invoice?.customer;
    const pre = invoice ? [c ? 'FACTURA' : 'FACTURA SIMPLIFICADA', `N.º ${invoice.numSerie}`] : ['Cuenta'];
    pre.push(`Fecha: ${stamp(when)}`);
    // F3: sustituye a la factura simplificada (tique) ya emitida.
    for (const r of invoice?.replaces || []) pre.push(`Sustituye a la factura`, `simplificada ${r.numSerie}`);
    // Factura completa: datos del cliente (destinatario).
    if (c) pre.push('', 'Cliente:', c.name, c.nif ? `NIF ${c.nif}` : `${c.country} · Doc. ${c.id}`, c.address, '');
    pre.push(`Pago: ${invoice?.method || sale.method || '-'}`);
    const area = areaOf(tables, table);
    pre.push(table && table !== 'Para recoger' ? `Mesa: ${table}${area ? ` · ${area}` : ''}` : 'Para llevar');
    const discount = Number(invoice?.discountPercent || sale.discountPercent || 0);
    const footer = [];
    // La leyenda «verificable / VERI*FACTU» solo va en la modalidad con remisión; el QR va siempre.
    if (invoice) footer.push(...(invoice.verifactu?.modo === 'noverifactu' ? [] : ['Factura verificable en la sede', 'electrónica de la AEAT', 'VERI*FACTU']), ...(invoice.verifactu?.entorno === 'pruebas' ? ['*** ENTORNO DE PRUEBAS ***'] : []));
    footer.push(...footerLines(footerText, DEFAULT_SALE_FOOTER));
    return {
      logo:true,
      header:e.tradeName || e.legalName || 'Kouzina Hub',
      subheader:[e.legalName && e.legalName !== e.tradeName ? e.legalName : '', e.address, e.nif ? `NIF ${e.nif}` : ''].filter(Boolean),
      preLines:pre,
      table:rows,
      lines:discount ? [`Descuento aplicado: ${discount} %`] : [],
      vat,
      total,
      bigTotal:true,
      qr:invoice?.verifactu?.qr,
      footer
    };
  }
  function invoiceTicket(invoice, fiscal, tables) { return saleReceipt({ invoice, fiscal:fiscal || invoice?.emisor || {}, tables }); }
  // Corte de caja: ventas, efectivo contado, tarjeta, IVA y movimientos. `corte` es el
  // cierre guardado (src/caja.js): se imprime igual al hacerlo que al sacar otra copia.
  function cashTicket(corte, { fiscal = {}, venue } = {}) {
    const v = corte.ventas, cash = corte.efectivo, card = corte.tarjeta, live = kind => corte.movs.filter(m => m.tipo === kind && !m.anulado);
    const hour = at => new Date(at).toLocaleTimeString('es-ES', { timeZone:'Europe/Madrid', hour:'2-digit', minute:'2-digit' });
    const gap = n => (n > 0 ? '+' : '') + num(n), word = n => (n > 0 ? ' (sobra)' : n < 0 ? ' (falta)' : ' (cuadra)');
    const names = { sala:'Sala', qr:'Carta QR', recogida:'Para recoger', 'sin-dato':'Sin dato' };
    const some = (label, x) => (x.n ? [[`${label} (${x.n})`, num(x.total)]] : []);
    const moves = [...live('entrada').map(m => [m.at, `${hour(m.at)} ${m.concepto}`, `+${num(m.importe)}`]), ...live('salida').map(m => [m.at, `${hour(m.at)} ${m.concepto}`, `-${num(m.importe)}`]), ...corte.gastos.map(g => [g.at, `${hour(g.at)} ${g.concepto}`, `-${num(g.importe)}`])].sort((a, b) => a[0] - b[0]).map(m => m.slice(1));
    const drawer = live('cajon').length;
    return {
      header:venue || fiscal.tradeName || fiscal.legalName || 'Kouzina Hub',
      subheader:`CORTE DE CAJA N.º ${corte.n}`,
      preLines:[`Desde: ${stamp(corte.desde)}`, `Hasta: ${stamp(corte.hasta)}`, ...(corte.por ? [`Hecho por: ${corte.por}`] : [])],
      rows:[
        'VENTAS', ['Cobros', String(v.cobros)], ['Cuentas', String(v.tickets)], ['Tique medio', num(v.ticketMedio)],
        ...v.porMetodo.map(m => [`${m.metodo} (${m.cobros})`, num(m.total)]),
        ...some('Descuentos', v.descuentos), ...some('Invitaciones', v.invitaciones), ...some('Anulado sin cobrar', v.anulados),
        ...(v.porOrigen.length ? [null, 'POR DÓNDE SE PIDIÓ', ...v.porOrigen.map(o => [names[o.origen] || o.origen, num(o.total)])] : []),
        null, 'EFECTIVO', ['Fondo inicial', num(cash.fondo)], ['Cobros en efectivo', num(cash.cobros)], ...(cash.entradas ? [['Entradas', `+${num(cash.entradas)}`]] : []), ...(cash.salidas ? [['Salidas', `-${num(cash.salidas)}`]] : []), ...(cash.gastos ? [['Gastos pagados', `-${num(cash.gastos)}`]] : []),
        ['Debe haber', num(cash.esperado), true],
        ...(cash.contado === null ? [['Contado', 'sin contar']] : [['Contado', num(cash.contado), true], [`Descuadre${word(cash.descuadre)}`, gap(cash.descuadre), true]]),
        ['Se retira', num(cash.retirada)], ['Queda en el cajón', num(cash.fondoSiguiente)],
        ...(card.cobrado || card.datafono !== null ? [null, 'TARJETA', ['Cobrado', num(card.cobrado)], ...(card.datafono === null ? [] : [['Total del datáfono', num(card.datafono)], [`Diferencia${word(card.descuadre)}`, gap(card.descuadre), true]])] : []),
        ...(moves.length || drawer ? [null, 'MOVIMIENTOS DE CAJA', ...moves, ...(drawer ? [['Cajón abierto sin cobrar', `${drawer} ${drawer === 1 ? 'vez' : 'veces'}`]] : [])] : []),
        ...(v.facturas.n ? [null, 'FACTURAS', ...v.facturas.series.map(s => [s.n > 1 ? `${s.primera} a ${s.ultima}` : s.primera, String(s.n)])] : []),
        ...(corte.abiertas.mesas ? [null, [`Mesas sin cobrar (${corte.abiertas.mesas})`, num(corte.abiertas.total)]] : []),
        ...(corte.tardios.n ? [null, [`Cobros sin conexión de antes del corte anterior (${corte.tardios.n})`, num(corte.tardios.total)]] : []),
        ...(corte.nota ? [null, [`Nota: ${corte.nota}`]] : [])
      ],
      vat:v.iva.map(i => ({ rate:i.tipo, base:i.base, cuota:i.cuota })),
      total:v.total, bigTotal:true
    };
  }
  function orderNeedsKitchenTicket(order) {
    if (!order || order.instant) return false;
    return order.status === 'preparing' || (order.status === 'new' && order.source === 'qr');
  }

  return { CODEPAGES, foldAscii, encodeText, selectCodepage, buildTicketBytes, qrBytes, logoBytes, tableLines, rowLines, vatLines, footerLines, DEFAULT_SALE_FOOTER, DEFAULT_ACCOUNT_FOOTER, drawerKickBytes, kitchenTicketBytes, cancelTicketBytes, takeCancelled, accountReceiptBytes, invoiceTicket, saleReceipt, cashTicket, orderNeedsKitchenTicket, money };
});
