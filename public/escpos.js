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
  function encodeText(text, codepage) {
    const clean = String(text || '').replace(/[  ]/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/•/g, '·');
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
  function buildTicketBytes({ header, subheader, lines, total, footer, preLines, qr }, options = {}) {
    const codepage = options.codepage || 'cp858';
    const width = Number(options.width) || 32;
    const line = text => [...encodeText(text, codepage), 0x0a];
    const bytes = [ESC, 0x40, ...selectCodepage(codepage)];
    bytes.push(ESC, 0x61, 0x01, ESC, 0x45, 0x01);
    bytes.push(...line(header));
    bytes.push(ESC, 0x45, 0x00);
    if (subheader) for (const sub of [].concat(subheader)) bytes.push(...line(sub));
    bytes.push(ESC, 0x61, 0x00);
    for (const pre of preLines || []) bytes.push(...line(pre));
    bytes.push(...line('-'.repeat(width)));
    for (const item of lines || []) bytes.push(...line(item));
    bytes.push(...line('-'.repeat(width)));
    if (total != null) { bytes.push(ESC, 0x45, 0x01); bytes.push(...line(`TOTAL: ${money(total)}`)); bytes.push(ESC, 0x45, 0x00); }
    if (qr) { bytes.push(ESC, 0x61, 0x01, ...line('QR tributario:'), ...qrBytes(qr), 0x0a, ESC, 0x61, 0x00); }
    if (footer) for (const foot of [].concat(footer)) bytes.push(...line(foot));
    bytes.push(0x0a, 0x0a, 0x0a);
    bytes.push(GS, 0x56, 0x42, 0x00); // GS V B 0 · corte con avance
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

  function kitchenTicketBytes(order) {
    return {
      header: order.tableId || 'Para recoger',
      subheader: `Comanda ${order.id.slice(-6).toUpperCase()} · ${new Date(order.createdAt || Date.now()).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Madrid'})}`,
      lines: (order.items || []).map(item => `${item.qty} x ${item.name}${item.modifiers?.length ? '  (' + item.modifiers.join(', ') + ')' : ''}`),
      total: null,
      footer: order.pickupCode ? `Recogida · código ${order.pickupCode}` : ''
    };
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

  function invoiceTicket(invoice) {
    const e = invoice.emisor || {};
    const issued = new Date(invoice.issuedAt).toLocaleString('es-ES', { timeZone:'Europe/Madrid' });
    return {
      header: e.tradeName || e.legalName,
      subheader: [e.legalName, `NIF ${e.nif}`, e.address].filter(Boolean),
      preLines: ['FACTURA SIMPLIFICADA', `N.º ${invoice.numSerie}`, `Fecha: ${issued}`, invoice.tableId && invoice.tableId !== 'Para recoger' ? `Mesa ${invoice.tableId}` : 'Para recoger'],
      lines: [
        ...invoice.lines.map(l => `${l.qty} x ${l.name}  ${money(l.total)}`),
        ...(invoice.discountPercent ? [`Descuento aplicado: ${invoice.discountPercent} %`] : []),
        '',
        ...invoice.desglose.map(d => `IVA ${d.vatRate}%  Base ${money(d.base)}  Cuota ${money(d.cuota)}`),
        `Forma de pago: ${invoice.method || '-'}`
      ],
      total: invoice.importeTotal,
      qr: invoice.verifactu?.qr,
      footer: ['Factura verificable en la sede', 'electrónica de la AEAT', 'VERI*FACTU', ...(invoice.verifactu?.entorno === 'pruebas' ? ['*** ENTORNO DE PRUEBAS ***'] : []), 'IVA incluido · Gracias por su visita']
    };
  }
  function orderNeedsKitchenTicket(order) {
    if (!order || order.instant) return false;
    return order.status === 'preparing' || (order.status === 'new' && order.source === 'qr');
  }

  return { CODEPAGES, foldAscii, encodeText, selectCodepage, buildTicketBytes, qrBytes, drawerKickBytes, kitchenTicketBytes, accountReceiptBytes, invoiceTicket, orderNeedsKitchenTicket, money };
});
