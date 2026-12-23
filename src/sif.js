// Modalidad «no VERI*FACTU» (sin remisión a la AEAT)
// --------------------------------------------------------------------------
// RD 1007/2023 y Orden HAC/1177/2024. El sistema no envía nada a la AEAT, pero:
//  - cada registro de facturación se firma (XAdES Enveloped, ver bridge/xades.mjs);
//  - se lleva un registro de eventos propio, encadenado con huella y firmado;
//  - cada 6 horas de funcionamiento se graba un evento resumen;
//  - los registros se pueden exportar para entregarlos si la AEAT los pide.
// La factura impresa lleva QR (de ValidarQRNoVerifactu), pero no la leyenda
// «Factura verificable / VERI*FACTU».
//
// Módulo puro y síncrono, como verifactu.js.
//
// IMPORTANTE: el registro de evento sigue EventosSIF.xsd según su estructura
// publicada; validar contra el XSD oficial antes de producción.
import { sha256Hex, fechaHoraHuso } from './verifactu.js';
import { xmlEscape } from './aeat.js';

export const NS_EVENTOS = 'https://www2.agenciatributaria.gob.es/static_files/common/internet/dep/aplicaciones/es/aeat/tike/cont/ws/EventosSIF.xsd';
export const SUMMARY_EVERY_MS = 6 * 60 * 60 * 1000;

export const EVENT_TYPES = {
  '01': 'Inicio del funcionamiento como sistema no VERI*FACTU',
  '02': 'Fin del funcionamiento como sistema no VERI*FACTU',
  '03': 'Lanzamiento de la detección de anomalías en los registros de facturación',
  '04': 'Anomalía en la integridad de los registros de facturación',
  '05': 'Lanzamiento de la detección de anomalías en los registros de evento',
  '06': 'Anomalía en la integridad de los registros de evento',
  '07': 'Restauración de copia de seguridad',
  '08': 'Exportación de registros de facturación',
  '09': 'Exportación de registros de evento',
  '10': 'Registro resumen de eventos',
  '90': 'Otros'
};

// Año natural en Madrid de un instante.
export const madridYear = ms => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', year: 'numeric' }).format(new Date(ms)));

// Regla del año natural: quien empieza un año en VERI*FACTU no puede pasar a
// la modalidad sin remisión hasta el 1 de enero siguiente.
export function modeChangeProblem({ from, to, verifactuYear, now }) {
  if (from === to) return '';
  if (to === 'noverifactu' && Number(verifactuYear) === madridYear(now)) {
    return `Este año ya se han emitido facturas en VERI*FACTU. Podrás pasar a «sin remisión» a partir del 1 de enero de ${madridYear(now) + 1}.`;
  }
  return '';
}

// Huella del registro de evento (especificaciones de la huella, apartado de eventos).
export function huellaEventoInput(e) {
  return `NIF=${e.producerNif || ''}&ID=&IdSistemaInformatico=${e.sistema.id}&Version=${e.sistema.version}` +
    `&NumeroInstalacion=${e.installationId}&NIF=${e.obligado.nif}&TipoEvento=${e.tipo}` +
    `&HuellaEvento=${e.anterior?.huella || ''}&FechaHoraHusoGenEvento=${e.fechaHoraHuso}`;
}

export function createEvent({ tipo, now, obligado, producer, sistema, installationId, prev = null, seq, detalle = '' }) {
  const e = {
    id: `E${String(seq).padStart(8, '0')}`, seq, tipo, at: now, fechaHoraHuso: fechaHoraHuso(now),
    obligado: { nif: obligado.nif, legalName: obligado.legalName },
    producerNif: producer?.nif || '', producerName: producer?.name || '',
    sistema: { name: sistema.name, id: sistema.id, version: sistema.version }, installationId,
    detalle: String(detalle || '').slice(0, 100),
    anterior: prev ? { tipo: prev.tipo, fechaHoraHuso: prev.fechaHoraHuso, huella: prev.huella } : null,
    estado: 'sin_firmar'
  };
  e.huella = sha256Hex(huellaEventoInput(e));
  return e;
}

// Registro de evento como documento propio, en forma canónica, listo para firmar.
export function eventXml(e) {
  const el = (n, v) => `<sf:${n}>${xmlEscape(v)}</sf:${n}>`;
  const chain = e.anterior
    ? '<sf:EventoAnterior>' + el('TipoEvento', e.anterior.tipo) + el('FechaHoraHusoGenEvento', e.anterior.fechaHoraHuso) + el('HuellaEvento', e.anterior.huella) + '</sf:EventoAnterior>'
    : el('PrimerEvento', 'S');
  return `<sf:RegistroEvento xmlns:sf="${NS_EVENTOS}">` +
    el('IDVersion', '1.0') +
    '<sf:Evento>' +
      '<sf:SistemaInformatico>' +
        el('NombreRazon', e.producerName) + el('NIF', e.producerNif) +
        el('NombreSistemaInformatico', e.sistema.name) + el('IdSistemaInformatico', e.sistema.id) +
        el('Version', e.sistema.version) + el('NumeroInstalacion', e.installationId) +
        el('TipoUsoPosibleSoloVerifactu', 'N') + el('TipoUsoPosibleMultiOT', 'N') + el('IndicadorMultiplesOT', 'N') +
      '</sf:SistemaInformatico>' +
      '<sf:ObligadoEmision>' + el('NombreRazon', e.obligado.legalName) + el('NIF', e.obligado.nif) + '</sf:ObligadoEmision>' +
      el('FechaHoraHusoGenEvento', e.fechaHoraHuso) +
      el('TipoEvento', e.tipo) +
      (e.detalle ? el('OtrosDatosEvento', e.detalle) : '') +
      '<sf:Encadenamiento>' + chain + '</sf:Encadenamiento>' +
      el('TipoHuella', '01') +
      el('HuellaEvento', e.huella) +
    '</sf:Evento>' +
  '</sf:RegistroEvento>';
}

// Comprueba la cadena de eventos (orden por seq).
export function verifyEventChain(events) {
  let prev = null;
  for (const e of events) {
    const expectedPrev = prev ? prev.huella : '';
    if ((e.anterior?.huella || '') !== expectedPrev) return { ok: false, at: e.id };
    if (sha256Hex(huellaEventoInput(e)) !== e.huella) return { ok: false, at: e.id };
    prev = e;
  }
  return { ok: true, count: events.length };
}

// Texto del resumen (OtrosDatosEvento, máx. 100 caracteres).
export function summaryText(counts, invoicesCount) {
  const types = Object.entries(counts || {}).sort().map(([t, n]) => `${t}x${n}`).join(' ');
  return `Facturas:${invoicesCount || 0} Eventos:${types || 'ninguno'}`.slice(0, 100);
}

// Fichero de exportación: los registros firmados, uno detrás de otro.
export function exportDocument(kind, records, { obligado, from, to }) {
  const root = kind === 'eventos' ? 'RegistrosEvento' : 'RegistrosFacturacion';
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    `<Exportacion tipo="${root}" nif="${xmlEscape(obligado.nif)}" desde="${xmlEscape(from || '')}" hasta="${xmlEscape(to || '')}" registros="${records.length}">` +
    records.join('') + '</Exportacion>';
}
