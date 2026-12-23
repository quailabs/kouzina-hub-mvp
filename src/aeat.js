// Remisión VERI*FACTU directa a la AEAT (servicio SOAP "SistemaFacturacion")
// --------------------------------------------------------------------------
// Fuente: AEAT, "Veri*Factu · Descripción del servicio web" (secciones 8-10) y
// esquemas SuministroLR.xsd / SuministroInformacion.xsd / RespuestaSuministro.xsd.
//
// Autenticación: certificado electrónico cualificado mediante TLS mutuo. En
// Cloudflare Workers se usa un binding `mtls_certificates` (AEAT_CERT) y se
// llama con env.AEAT_CERT.fetch(...). El certificado es el del presentador
// (QuAI Labs como representante / colaborador social, o el propio restaurante).
//
// IMPORTANTE: generado sin acceso a los XSD originales desde este entorno.
// Validar contra los esquemas oficiales en el entorno de pruebas antes de
// producción (ver docs/VERIFACTU.md).

export const AEAT_ENDPOINTS = {
  pruebas: 'https://prewww1.aeat.es/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP',
  produccion: 'https://www1.agenciatributaria.gob.es/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP',
  // Certificados de sello de entidad usan los hosts www10 / prewww10.
  pruebasSello: 'https://prewww10.aeat.es/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP',
  produccionSello: 'https://www10.agenciatributaria.gob.es/wlpl/TIKE-CONT/ws/SistemaFacturacion/VerifactuSOAP'
};
const NS_LR = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/SuministroLR.xsd';
export const NS_INFO = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/SuministroInformacion.xsd';

export const MAX_RECORDS_PER_SUBMISSION = 1000;
export const INITIAL_WAIT_SECONDS = 60;

// Solo & < > (y \r): así el texto ya está en forma canónica C14N y el mismo
// XML sirve para firmar los registros en la modalidad no VERI*FACTU.
export function xmlEscape(value) {
  return String(value ?? '').replace(/[&<>\r]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '\r':'&#xD;' }[c]));
}
const money = n => (Math.round(Number(n) * 100) / 100).toFixed(2);
const el = (name, value) => `<sum1:${name}>${xmlEscape(value)}</sum1:${name}>`;

// Factura completa (F1): el cliente va en Destinatarios, con NIF o, si es
// extranjero, con IDOtro (país, tipo de documento y número).
function destinatarios(c) {
  if (!c) return '';
  const id = c.nif ? el('NIF', c.nif) : '<sum1:IDOtro>' + el('CodigoPais', c.country) + el('IDType', c.idType) + el('ID', c.id) + '</sum1:IDOtro>';
  return '<sum1:Destinatarios><sum1:IDDestinatario>' + el('NombreRazon', c.name) + id + '</sum1:IDDestinatario></sum1:Destinatarios>';
}
// F3: facturas simplificadas a las que sustituye esta factura completa.
function sustituidas(invoice) {
  if (!invoice.replaces?.length) return '';
  return '<sum1:FacturasSustituidas>' + invoice.replaces.map(r =>
    '<sum1:IDFacturaSustituida>' + el('IDEmisorFactura', invoice.emisor.nif) + el('NumSerieFactura', r.numSerie) + el('FechaExpedicionFactura', r.fecha) + '</sum1:IDFacturaSustituida>').join('') +
    '</sum1:FacturasSustituidas>';
}
// Un registro de alta (factura simplificada F2 o completa F1) en el formato de SuministroInformacion.xsd.
export function registroAltaXml(invoice, { producer, installationId }) {
  const v = invoice.verifactu;
  const desglose = invoice.desglose.map(d =>
    '<sum1:DetalleDesglose>' +
      el('Impuesto', '01') +            // IVA
      el('ClaveRegimen', '01') +        // régimen general
      el('CalificacionOperacion', 'S1') + // sujeta y no exenta, sin inversión del sujeto pasivo
      el('TipoImpositivo', money(d.vatRate)) +
      el('BaseImponibleOimporteNoSujeto', money(d.base)) +
      el('CuotaRepercutida', money(d.cuota)) +
    '</sum1:DetalleDesglose>').join('');
  const encadenamiento = v.registroAnterior
    ? '<sum1:RegistroAnterior>' + el('IDEmisorFactura', invoice.emisor.nif) + el('NumSerieFactura', v.registroAnterior.numSerie) +
      el('FechaExpedicionFactura', v.registroAnterior.fecha) + el('Huella', v.registroAnterior.huella) + '</sum1:RegistroAnterior>'
    : el('PrimerRegistro', 'S');
  return '<sum:RegistroFactura><sum1:RegistroAlta>' +
    el('IDVersion', '1.0') +
    '<sum1:IDFactura>' + el('IDEmisorFactura', invoice.emisor.nif) + el('NumSerieFactura', invoice.numSerie) + el('FechaExpedicionFactura', invoice.fecha) + '</sum1:IDFactura>' +
    el('NombreRazonEmisor', invoice.emisor.legalName) +
    (v.subsanacion ? el('Subsanacion', 'S') : '') +
    (v.rechazoPrevio ? el('RechazoPrevio', v.rechazoPrevio) : '') +
    el('TipoFactura', invoice.tipo) +
    sustituidas(invoice) +
    el('DescripcionOperacion', 'Servicio de hostelería') +
    destinatarios(invoice.customer) +
    '<sum1:Desglose>' + desglose + '</sum1:Desglose>' +
    el('CuotaTotal', money(invoice.cuotaTotal)) +
    el('ImporteTotal', money(invoice.importeTotal)) +
    '<sum1:Encadenamiento>' + encadenamiento + '</sum1:Encadenamiento>' +
    '<sum1:SistemaInformatico>' +
      el('NombreRazon', producer.name) + el('NIF', producer.nif) +
      el('NombreSistemaInformatico', v.sistema?.name || 'Kouzina Hub') + el('IdSistemaInformatico', v.sistema?.id || 'KH') +
      el('Version', v.sistema?.version || '0.9.0') + el('NumeroInstalacion', installationId) +
      el('TipoUsoPosibleSoloVerifactu', 'N') + el('TipoUsoPosibleMultiOT', 'N') + el('IndicadorMultiplesOT', 'N') +
    '</sum1:SistemaInformatico>' +
    el('FechaHoraHusoGenRegistro', v.fechaHoraHusoGenRegistro) +
    el('TipoHuella', '01') +             // SHA-256
    el('Huella', v.huella) +
    '</sum1:RegistroAlta></sum:RegistroFactura>';
}

// El registro de alta solo, como documento propio, listo para firmar (no VERI*FACTU).
export function registroAltaFirmable(invoice, opts) {
  const inner = registroAltaXml(invoice, opts).replace(/^<sum:RegistroFactura><sum1:RegistroAlta>/, '').replace(/<\/sum1:RegistroAlta><\/sum:RegistroFactura>$/, '');
  return `<sum1:RegistroAlta xmlns:sum1="${NS_INFO}">${inner}</sum1:RegistroAlta>`;
}

export function buildSubmission(invoices, { obligado, producer, installationId }) {
  if (!invoices.length || invoices.length > MAX_RECORDS_PER_SUBMISSION) throw new Error('Entre 1 y 1000 registros por envío');
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:sum="${NS_LR}" xmlns:sum1="${NS_INFO}">` +
    '<soapenv:Header/><soapenv:Body><sum:RegFactuSistemaFacturacion>' +
    '<sum:Cabecera><sum1:ObligadoEmision>' + el('NombreRazon', obligado.legalName) + el('NIF', obligado.nif) + '</sum1:ObligadoEmision></sum:Cabecera>' +
    invoices.map(inv => registroAltaXml(inv, { producer, installationId })).join('') +
    '</sum:RegFactuSistemaFacturacion></soapenv:Body></soapenv:Envelope>';
}

// --- Lectura de la respuesta (sin DOMParser: Workers no lo tiene) ---------
const tag = name => new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`);
const tagAll = name => new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'g');
const textOf = (xml, name) => { const m = tag(name).exec(xml || ''); return m ? unescapeXml(m[1].trim()) : ''; };
function unescapeXml(s) { return s.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&'); }

export function parseResponse(xml) {
  const fault = tag('Fault').exec(xml || '');
  if (fault) {
    const code = textOf(fault[1], 'faultcode');
    // env:Client → el mensaje está mal (no reenviar igual); env:Server → reintentar.
    return { fault:true, retry:/server/i.test(code), code, message:textOf(fault[1], 'faultstring') || 'Error SOAP' };
  }
  const lines = [...(xml || '').matchAll(tagAll('RespuestaLinea'))].map(m => {
    const body = m[1];
    const dup = tag('RegistroDuplicado').exec(body);
    return {
      numSerie: textOf(textOf(body, 'IDFactura') || body, 'NumSerieFactura'),
      estado: textOf(body, 'EstadoRegistro'),
      codigo: textOf(body, 'CodigoErrorRegistro'),
      descripcion: textOf(body, 'DescripcionErrorRegistro'),
      duplicado: dup ? { estado: textOf(dup[1], 'EstadoRegistroDuplicado'), codigo: textOf(dup[1], 'CodigoErrorRegistro'), descripcion: textOf(dup[1], 'DescripcionErrorRegistro') } : null
    };
  });
  const wait = Number(textOf(xml, 'TiempoEsperaEnvio'));
  return { fault:false, csv:textOf(xml, 'CSV'), estadoEnvio:textOf(xml, 'EstadoEnvio'), waitSeconds:Number.isFinite(wait) && wait > 0 ? wait : INITIAL_WAIT_SECONDS, lines };
}

// Traduce una línea de respuesta al estado que guarda Kouzina.
export function lineStatus(line) {
  if (line.estado === 'Correcto') return 'aceptado';
  if (line.estado === 'AceptadoConErrores') return 'aceptado_errores';
  // Duplicado: la AEAT ya tenía este registro (p. ej. un reintento tras corte de red).
  if (line.duplicado && /^Correcta$/i.test(line.duplicado.estado)) return 'aceptado';
  if (line.duplicado && /^AceptadaConErrores$/i.test(line.duplicado.estado)) return 'aceptado_errores';
  return 'rechazado';
}
