// Campos que admite un perfil (base, tipo de negocio o cliente). Esta lista es la
// única: con ella se valida, se avisa de las erratas y se pinta el panel.
//
// privado: identifica a una empresa o es una clave. No se admite en los archivos que
// van al repositorio (es público): se guarda en fabrica/privado/, que git ignora.
// soloFabrica: además es común a todos los clientes y nunca entra en un ejecutable.
// propio: es de cada cliente y no se hereda.
import { nifValid } from '../../src/verifactu.js';
import { MACHINES } from './maquinas.mjs';

export const GROUPS = [
  { id:'identidad', nombre:'Identidad', ayuda:'Lo que se ve en la ventana del servidor, la app, el icono y el tique.' },
  { id:'facturacion', nombre:'Facturación VeriFactu', ayuda:'Sale ya puesto en Configuración > Facturación. La facturación no se activa sola: eso lo decide cada local en su ordenador.' },
  { id:'sala', nombre:'Sala y carta', ayuda:'Con esto arranca un local nuevo. Lo que el local cambie después en la app se respeta al actualizar.' },
  { id:'tique', nombre:'Tique', ayuda:'Texto del pie. Se puede cambiar después en Hardware e impresoras.' },
  { id:'nube', nombre:'Nube', ayuda:'Para los pedidos por QR, la tarjeta de fidelidad y la copia del local.' },
  { id:'ejecutable', nombre:'Ejecutable', ayuda:'Nombre del archivo y máquinas para las que se saca.' },
  { id:'fabricante', nombre:'Fabricante del software', ayuda:'VeriFactu exige identificar al fabricante en cada factura.' },
];

const text = max => v => (typeof v !== 'string' || !v.trim() ? 'escribe un texto' : v.length > max ? `máximo ${max} letras` : '');
const oneOf = (...values) => v => (values.includes(v) ? '' : `usa uno de estos: ${values.join(', ')}`);

export const FIELDS = [
  { clave:'nombre', grupo:'identidad', tipo:'texto', nombre:'Nombre del restaurante', ejemplo:'Los Portales', propio:true, valida:text(40) },
  { clave:'nombreCorto', grupo:'identidad', tipo:'texto', nombre:'Nombre corto', ayuda:'Para debajo del icono en el móvil. Si no se pone, se usa el nombre.', valida:text(14) },
  { clave:'local', grupo:'identidad', tipo:'texto', nombre:'Identificador del local', ayuda:'Va en los enlaces y en la carpeta de datos. No lo cambies con el local ya funcionando.', propio:true, valida:v => (/^[a-z0-9-]{1,60}$/.test(v) ? '' : 'solo minúsculas, números y guiones') },
  { clave:'marca.color', grupo:'identidad', tipo:'color', nombre:'Color', valida:v => (/^#[0-9a-f]{6}$/i.test(v) ? '' : 'escribe un color como #9e1b1e') },
  { clave:'marca.icono', grupo:'identidad', tipo:'imagen', nombre:'Icono', ayuda:'Cuadrado, PNG de 512 × 512 o más.' },
  { clave:'marca.logoTique', grupo:'identidad', tipo:'imagen', nombre:'Logo del tique', ayuda:'Se imprime en blanco y negro.' },
  { clave:'marca.producto', grupo:'identidad', tipo:'texto', nombre:'Nombre del programa', valida:text(30) },
  { clave:'marca.lema', grupo:'identidad', tipo:'texto', nombre:'Lema del pie', valida:text(80) },

  { clave:'fiscal.nombreComercial', grupo:'facturacion', tipo:'texto', nombre:'Nombre comercial', ayuda:'Si no se pone, se usa el nombre del restaurante.', valida:text(120) },
  { clave:'fiscal.razonSocial', grupo:'facturacion', tipo:'texto', nombre:'Razón social', privado:true, valida:text(120) },
  { clave:'fiscal.nif', grupo:'facturacion', tipo:'texto', nombre:'NIF', privado:true, valida:v => (nifValid(v) ? '' : 'la letra o el dígito de control no cuadra') },
  { clave:'fiscal.direccion', grupo:'facturacion', tipo:'texto', nombre:'Dirección', privado:true, valida:text(200) },
  { clave:'fiscal.serie', grupo:'facturacion', tipo:'texto', nombre:'Serie de las facturas', valida:v => (/^[0-9A-Z-]{1,10}$/.test(v) ? '' : 'de 1 a 10 mayúsculas, números o guiones') },
  { clave:'fiscal.iva', grupo:'facturacion', tipo:'opcion', nombre:'IVA de la carta', opciones:[[10, '10 %'], [21, '21 %'], [5, '5 %'], [4, '4 %'], [0, '0 %']], valida:oneOf(0, 4, 5, 10, 21) },
  { clave:'fiscal.modalidad', grupo:'facturacion', tipo:'opcion', nombre:'Modalidad', opciones:[['verifactu', 'VERI*FACTU (se envía a la AEAT)'], ['sin-remision', 'Sin remisión (se firma y se guarda en el local)']], valida:oneOf('verifactu', 'sin-remision') },
  { clave:'fiscal.entorno', grupo:'facturacion', tipo:'opcion', nombre:'Entorno de la AEAT', opciones:[['pruebas', 'Pruebas'], ['produccion', 'Producción']], valida:oneOf('pruebas', 'produccion') },

  { clave:'mesas', grupo:'sala', tipo:'mesas', nombre:'Mesas por zona', valida:validateTables },
  { clave:'carta', grupo:'sala', tipo:'carta', nombre:'Carta inicial' },
  { clave:'ajustes.pagoInmediato', grupo:'sala', tipo:'si-no', nombre:'Pago inmediato en toda la carta', ayuda:'Los pedidos pasan directos a «Listos para cobrar» y no imprimen comanda de cocina.', valida:oneOf(true, false) },
  { clave:'ajustes.costeObjetivo', grupo:'sala', tipo:'numero', nombre:'Coste objetivo por plato (%)', valida:v => (Number.isFinite(v) && v >= 5 && v <= 90 ? '' : 'un número entre 5 y 90') },

  { clave:'tique.pieCobro', grupo:'tique', tipo:'lineas', nombre:'Pie del tique al cobrar', valida:v => (typeof v === 'string' && v.length <= 500 ? '' : 'máximo 500 letras') },
  { clave:'tique.pieCuenta', grupo:'tique', tipo:'lineas', nombre:'Pie de la cuenta provisional', valida:v => (typeof v === 'string' && v.length <= 500 ? '' : 'máximo 500 letras') },

  { clave:'nube.url', grupo:'nube', tipo:'texto', nombre:'Dirección de Kouzina en la nube', ejemplo:'https://kh.quailabs.tech', valida:validateCloudUrl },
  { clave:'nube.clave', grupo:'nube', tipo:'clave', nombre:'Clave de sincronización del local', ayuda:'Con la clave maestra guardada en los datos comunes se calcula sola, distinta para cada local.', privado:true, valida:text(200) },

  { clave:'nube.claveMaestra', grupo:'nube', tipo:'clave', nombre:'Clave maestra de la nube', ayuda:'El secreto KOUZINA_HUB_SECRET del Worker. No sale de este ordenador: con ella se calcula la clave de cada local.', privado:true, soloFabrica:true },

  { clave:'ejecutable.nombre', grupo:'ejecutable', tipo:'texto', nombre:'Nombre del ejecutable', ayuda:'Si no se pone, se usa el nombre del restaurante.', valida:v => (/^[^\\/:*?"<>|\u0000-\u001f]{1,40}$/.test(String(v)) && !/[. ]$/.test(v) ? '' : 'sin / \\ : * ? " < > | y sin punto ni espacio al final') },
  { clave:'ejecutable.maquinas', grupo:'ejecutable', tipo:'maquinas', nombre:'Máquinas', valida:v => (Array.isArray(v) && v.length && v.every(m => MACHINES[m]) ? '' : `lista con: ${Object.keys(MACHINES).join(', ')}`) },
  { clave:'ejecutable.node', grupo:'ejecutable', tipo:'texto', nombre:'Versión de Node.js', ayuda:'La misma para todos los clientes; se cambia en la base.', valida:v => (/^\d{2}\.\d+\.\d+$/.test(v) ? '' : 'una versión exacta, como 22.24.0') },
  { clave:'firma.windows', grupo:'ejecutable', tipo:'texto', nombre:'Orden para firmar el .exe', ayuda:'Opcional. Con un certificado de firma de código, Windows deja de avisar al instalar.', ejemplo:'signtool sign /n "Mi empresa" /fd SHA256 {archivo}', privado:true, soloFabrica:true },

  { clave:'fabricante.marca', grupo:'fabricante', tipo:'texto', nombre:'Marca', valida:text(60) },
  { clave:'fabricante.web', grupo:'fabricante', tipo:'texto', nombre:'Web', valida:v => (/^https:\/\/\S+$/.test(v) ? '' : 'una dirección https://') },
  { clave:'fabricante.nif', grupo:'fabricante', tipo:'texto', nombre:'NIF del fabricante', privado:true, valida:v => (nifValid(v) ? '' : 'la letra o el dígito de control no cuadra') },
  { clave:'fabricante.nombre', grupo:'fabricante', tipo:'texto', nombre:'Razón social del fabricante', privado:true, valida:text(120) },
];
export const FIELD = Object.fromEntries(FIELDS.map(f => [f.clave, f]));

// Claves que solo describen el nivel: no se heredan.
export const META = ['hereda', 'titulo', 'descripcion'];
// Las de fabrica/privado/comun.json que usa la fábrica y nunca entran en un ejecutable.
export const FACTORY_ONLY = FIELDS.filter(f => f.soloFabrica).map(f => f.clave);

function validateTables(list) {
  if (!Array.isArray(list) || !list.length) return 'añade al menos una zona';
  const seen = new Set();
  for (const z of list) {
    if (!z || typeof z !== 'object' || !String(z.zona || '').trim() || String(z.zona).length > 30) return 'cada zona necesita un nombre de hasta 30 letras';
    if (!Array.isArray(z.lista) && !(Number.isInteger(z.cantidad) && z.cantidad >= 1 && z.cantidad <= 200)) return `en «${z.zona}» indica cuántas mesas hay (de 1 a 200)`;
    if (!Array.isArray(z.lista) && !/^[\p{L}\d -]{0,12}$/u.test(String(z.prefijo ?? ''))) return `en «${z.zona}» el prefijo solo lleva letras y números`;
    for (const id of tableIds(z)) { if (seen.has(id)) return `la mesa «${id}» está repetida`; seen.add(id); }
  }
  return seen.size > 300 ? 'máximo 300 mesas' : '';
}
// { zona, prefijo, cantidad, desde } → T1, T2… o { zona, lista:[…] } para nombres sueltos.
export function tableIds(z) {
  const from = Number.isInteger(z.desde) ? z.desde : 1;
  return (Array.isArray(z.lista) ? z.lista : Array.from({ length:z.cantidad }, (_, i) => `${z.prefijo ?? ''}${from + i}`)).map(id => String(id).trim().toUpperCase()).filter(Boolean);
}

function validateCloudUrl(v) {
  let url;
  try { url = new URL(v); } catch (_) { return 'escribe una dirección como https://kh.quailabs.tech'; }
  if (url.protocol !== 'https:') return 'tiene que empezar por https://';
  if (url.username || url.password) return 'sin usuario ni contraseña: el ejecutable se reparte y cualquiera podría leerlos';
  return '';
}
