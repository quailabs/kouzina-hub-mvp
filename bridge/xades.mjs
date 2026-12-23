// Firma XAdES Enveloped de los registros de facturación y de evento
// (modalidad «no VERI*FACTU», Orden HAC/1177/2024).
// --------------------------------------------------------------------------
// - Lee el certificado del restaurante (.pfx / .p12) sin dependencias: Node no
//   expone la clave privada de un PKCS#12, así que aquí hay un lector mínimo.
// - Firma el nodo raíz (RegistroAlta o RegistroEvento) con la firma dentro de
//   él (enveloped), XAdES-EPES con la política de firma de la AGE, RSA-SHA256 y
//   canonicalización C14N 1.0.
// - El XML que se firma ya viene en forma canónica (sin espacios, un solo
//   espacio de nombres declarado en la raíz), que es lo que genera src/sif.js.
import crypto from 'node:crypto';

// --- DER/BER mínimo -------------------------------------------------------
function readNode(buf, off) {
  const tag = buf[off];
  let len = buf[off + 1], pos = off + 2;
  if (len === 0x80) {
    // Longitud indefinida (BER): hijos hasta 00 00.
    const children = []; let p = pos;
    while (!(buf[p] === 0 && buf[p + 1] === 0)) { const c = readNode(buf, p); children.push(c); p = c.end; }
    return { tag, cons: true, start: pos, end: p + 2, children, buf };
  }
  if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + buf[pos + i]; pos += n; }
  const node = { tag, cons: !!(tag & 0x20), start: pos, end: pos + len, buf };
  return node;
}
function kids(node) {
  if (node.children) return node.children;
  const out = []; let p = node.start;
  while (p < node.end) { const c = readNode(node.buf, p); out.push(c); p = c.end; }
  return (node.children = out);
}
const bytes = node => node.cons ? Buffer.concat(kids(node).map(bytes)) : node.buf.subarray(node.start, node.end);
function oid(node) {
  const b = bytes(node); const parts = [Math.floor(b[0] / 40), b[0] % 40]; let v = 0;
  for (let i = 1; i < b.length; i++) { v = v * 128 + (b[i] & 0x7f); if (!(b[i] & 0x80)) { parts.push(v); v = 0; } }
  return parts.join('.');
}
const int = node => { let v = 0; for (const x of bytes(node)) v = v * 256 + x; return v; };
const parseDer = buf => readNode(buf, 0);

// --- KDF y cifrados de PKCS#12 -------------------------------------------
function bmpPassword(pw) {
  const out = Buffer.alloc((pw.length + 1) * 2);
  for (let i = 0; i < pw.length; i++) out.writeUInt16BE(pw.charCodeAt(i), i * 2);
  return out;
}
// RFC 7292, apéndice B.2.
function pkcs12Kdf(hash, password, salt, id, iterations, n) {
  const u = hash === 'sha1' ? 20 : hash === 'sha256' ? 32 : 64, v = hash === 'sha512' ? 128 : 64;
  const D = Buffer.alloc(v, id);
  const fill = src => { if (!src.length) return Buffer.alloc(0); const len = v * Math.ceil(src.length / v); const out = Buffer.alloc(len); for (let i = 0; i < len; i++) out[i] = src[i % src.length]; return out; };
  let I = Buffer.concat([fill(salt), fill(password)]);
  const out = [];
  for (let done = 0; done < n; done += u) {
    let A = crypto.createHash(hash).update(Buffer.concat([D, I])).digest();
    for (let i = 1; i < iterations; i++) A = crypto.createHash(hash).update(A).digest();
    out.push(A);
    const B = fill(A).subarray(0, v);
    for (let j = 0; j < I.length; j += v) {
      let carry = 1;
      for (let k = v - 1; k >= 0; k--) { const s = I[j + k] + B[k] + carry; I[j + k] = s & 0xff; carry = s >> 8; }
    }
  }
  return Buffer.concat(out).subarray(0, n);
}

// RC2 (RFC 2268), solo descifrado CBC: certificados exportados con OpenSSL
// antiguo o Windows usan pbeWithSHAAnd40BitRC2-CBC, que Node ya no trae.
function rc2Decrypt(key, iv, data, effBits) {
  // Expansión de clave
  const L = Buffer.alloc(128); key.copy(L);
  const T = key.length, T8 = (effBits + 7) >> 3, TM = 0xff % (1 << (8 + effBits - 8 * T8));
  for (let i = T; i < 128; i++) L[i] = RC2_PI[(L[i - 1] + L[i - T]) & 0xff];
  L[128 - T8] = RC2_PI[L[128 - T8] & TM];
  for (let i = 127 - T8; i >= 0; i--) L[i] = RC2_PI[L[i + 1] ^ L[i + T8]];
  const K = new Uint16Array(64); for (let i = 0; i < 64; i++) K[i] = L[2 * i] | (L[2 * i + 1] << 8);
  const out = Buffer.alloc(data.length); let prev = Buffer.from(iv);
  for (let off = 0; off < data.length; off += 8) {
    const R = [0, 1, 2, 3].map(i => data[off + 2 * i] | (data[off + 2 * i + 1] << 8));
    let j = 63;
    const rmix = () => {
      for (let i = 3; i >= 0; i--) {
        const s = [1, 2, 3, 5][i];
        R[i] = ((R[i] >>> s) | (R[i] << (16 - s))) & 0xffff;
        R[i] = (R[i] - K[j--] - (R[(i + 3) & 3] & R[(i + 2) & 3]) - ((~R[(i + 3) & 3]) & R[(i + 1) & 3])) & 0xffff;
      }
    };
    const rmash = () => { for (let i = 3; i >= 0; i--) R[i] = (R[i] - K[R[(i + 3) & 3] & 63]) & 0xffff; };
    for (let r = 0; r < 5; r++) rmix(); rmash();
    for (let r = 0; r < 6; r++) rmix(); rmash();
    for (let r = 0; r < 5; r++) rmix();
    for (let i = 0; i < 4; i++) { out[off + 2 * i] = (R[i] & 0xff) ^ prev[2 * i]; out[off + 2 * i + 1] = (R[i] >> 8) ^ prev[2 * i + 1]; }
    prev = data.subarray(off, off + 8);
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 8) throw new Error('bad decrypt');
  return out.subarray(0, out.length - pad);
}
const RC2_PI = Buffer.from(
  'd978f9c419ddb5ed28e9fd794aa0d89dc67e37832b76538e624c6488448bfba2' +
  '179a59f587b34f1361456d8d09817d32bd8f40eb86b77b0bf09521225c6b4e82' +
  '54d66593ce60b21c7356c014a78cf1dc1275ca1f3bbee4d1423dd430a33cb626' +
  '6fbf0eda4669075727f21d9bbc944303f811c7f690ef3ee706c3d52fc8661ed7' +
  '08e8eade8052eef784aa72ac354d6a2a961ad2715a1549744b9fd05e0418a4ec' +
  'c2e0416e0f51cbcc2491af50a1f47039997c3a8523b8b47afc02365b25559731' +
  '2d5dfa98e38a92ae05df2910676cbac9d300e6cfe19ea82c6316013f58e289a9' +
  '0d38341bab33ffb0bb480c5fb9b1cd2ec5f3db47e5a59c770aa62068fe7fc1ad', 'hex');

function decrypt(algNode, data, password) {
  const [algOid, params] = kids(algNode);
  const alg = oid(algOid);
  if (alg === '1.2.840.113549.1.5.13') { // PBES2
    const [kdf, enc] = kids(params);
    const [kdfOid, kdfParams] = kids(kdf);
    if (oid(kdfOid) !== '1.2.840.113549.1.5.12') throw new Error('KDF no soportada');
    const kp = kids(kdfParams);
    const salt = bytes(kp[0]), iter = int(kp[1]);
    let prf = 'sha1';
    for (const n of kp.slice(2)) if (n.tag === 0x30) prf = { '1.2.840.113549.2.7': 'sha1', '1.2.840.113549.2.9': 'sha256', '1.2.840.113549.2.10': 'sha384', '1.2.840.113549.2.11': 'sha512' }[oid(kids(n)[0])] || 'sha1';
    const [encOid, iv] = kids(enc);
    const cipher = { '2.16.840.1.101.3.4.1.2': ['aes-128-cbc', 16], '2.16.840.1.101.3.4.1.22': ['aes-192-cbc', 24], '2.16.840.1.101.3.4.1.42': ['aes-256-cbc', 32], '1.2.840.113549.3.7': ['des-ede3-cbc', 24] }[oid(encOid)];
    if (!cipher) throw new Error('Cifrado del certificado no soportado');
    const key = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iter, cipher[1], prf);
    const d = crypto.createDecipheriv(cipher[0], key, bytes(iv));
    return Buffer.concat([d.update(data), d.final()]);
  }
  const p = kids(params), salt = bytes(p[0]), iter = int(p[1]), pw = bmpPassword(password);
  if (alg === '1.2.840.113549.1.12.1.3' || alg === '1.2.840.113549.1.12.1.4') { // 3DES de 3 o 2 claves
    const kl = alg.endsWith('.3') ? 24 : 16;
    let key = pkcs12Kdf('sha1', pw, salt, 1, iter, kl);
    if (kl === 16) key = Buffer.concat([key, key.subarray(0, 8)]);
    const iv = pkcs12Kdf('sha1', pw, salt, 2, iter, 8);
    const d = crypto.createDecipheriv('des-ede3-cbc', key, iv);
    return Buffer.concat([d.update(data), d.final()]);
  }
  if (alg === '1.2.840.113549.1.12.1.6' || alg === '1.2.840.113549.1.12.1.5') { // RC2 40 / 128
    const kl = alg.endsWith('.6') ? 5 : 16;
    const key = pkcs12Kdf('sha1', pw, salt, 1, iter, kl), iv = pkcs12Kdf('sha1', pw, salt, 2, iter, 8);
    return rc2Decrypt(key, iv, data, kl * 8);
  }
  throw new Error(`Cifrado del certificado no soportado (${alg})`);
}

// Devuelve { key: KeyObject, cert: Buffer DER, chain: [Buffer] }.
export function readPfx(pfxBuffer, password = '') {
  const pfx = parseDer(Buffer.from(pfxBuffer));
  const [, authSafe, macData] = kids(pfx);
  const [ctype, ccontent] = kids(authSafe);
  if (oid(ctype) !== '1.2.840.113549.1.7.1') throw new Error('Certificado .pfx no válido');
  const authBytes = bytes(kids(ccontent)[0]);
  if (macData) {
    const [digestInfo, macSalt, iterNode] = kids(macData);
    const [algId, digest] = kids(digestInfo);
    const hash = { '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.3': 'sha512' }[oid(kids(algId)[0])] || 'sha1';
    const size = hash === 'sha1' ? 20 : hash === 'sha256' ? 32 : 64;
    const key = pkcs12Kdf(hash, bmpPassword(password), bytes(macSalt), 3, iterNode ? int(iterNode) : 1, size);
    const mac = crypto.createHmac(hash, key).update(authBytes).digest();
    if (!mac.equals(bytes(digest))) throw new Error('La contraseña del certificado no es correcta');
  }
  const keys = [], certs = [];
  const bagsOf = safeContents => {
    for (const bag of kids(safeContents)) {
      const [bagId, bagValueWrap, attrs] = kids(bag);
      const id = oid(bagId), value = kids(bagValueWrap)[0];
      let localKeyId = '';
      for (const a of attrs ? kids(attrs) : []) { const [aOid, aSet] = kids(a); if (oid(aOid) === '1.2.840.113549.1.9.21') localKeyId = bytes(kids(aSet)[0]).toString('hex'); }
      if (id === '1.2.840.113549.1.12.10.1.2') {
        const [alg, enc] = kids(value);
        keys.push({ der: decrypt(alg, bytes(enc), password), localKeyId });
      } else if (id === '1.2.840.113549.1.12.10.1.1') {
        keys.push({ localKeyId, plain: value });
      } else if (id === '1.2.840.113549.1.12.10.1.3') {
        const [certType, certVal] = kids(value);
        if (oid(certType) === '1.2.840.113549.1.9.22.1') certs.push({ der: bytes(kids(certVal)[0]), localKeyId });
      }
    }
  };
  for (const ci of kids(parseDer(authBytes))) {
    const [t, c] = kids(ci);
    const type = oid(t);
    if (type === '1.2.840.113549.1.7.1') bagsOf(parseDer(bytes(kids(c)[0])));
    else if (type === '1.2.840.113549.1.7.6') {
      const [, eci] = kids(kids(c)[0]);
      const [, alg, encContent] = kids(eci);
      bagsOf(parseDer(decrypt(alg, bytes(encContent), password)));
    }
  }
  if (!keys.length) throw new Error('El certificado no contiene la clave privada');
  const k = keys[0];
  const key = k.plain
    ? crypto.createPrivateKey({ key: reencode(k.plain), format: 'der', type: 'pkcs8' })
    : crypto.createPrivateKey({ key: k.der, format: 'der', type: 'pkcs8' });
  const cert = (certs.find(c => k.localKeyId && c.localKeyId === k.localKeyId) || certs.find(c => matchesKey(c.der, key)) || certs[0])?.der;
  if (!cert) throw new Error('El .pfx no contiene el certificado');
  return { key, cert, chain: certs.map(c => c.der).filter(d => d !== cert) };
}
function reencode(node) {
  // Reconstruye la cabecera DER de un nodo (para KeyBag sin cifrar).
  const content = node.buf.subarray(node.start, node.end), len = content.length;
  const head = len < 128 ? Buffer.from([node.tag, len]) : len < 256 ? Buffer.from([node.tag, 0x81, len]) : Buffer.from([node.tag, 0x82, len >> 8, len & 255]);
  return Buffer.concat([head, content]);
}
function matchesKey(certDer, key) {
  try { return new crypto.X509Certificate(certDer).checkPrivateKey(key); } catch (_) { return false; }
}

// --- XAdES ---------------------------------------------------------------
const NS_DS = 'http://www.w3.org/2000/09/xmldsig#';
const NS_XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
// Política de firma de la AGE (la que pide la AEAT para los registros).
export const POLICY = {
  id: 'urn:oid:2.16.724.1.3.1.1.2.1.9',
  url: 'https://sede.administracion.gob.es/politica_de_firma_anexo_1.pdf',
  sha1: 'G7roucf600+f03r/o0bAOQ6WAs0='
};
const b64 = buf => Buffer.from(buf).toString('base64');
const digest = (alg, data) => crypto.createHash(alg).update(data).digest('base64');
const attrEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');
const textEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');

// Nombre del emisor en formato RFC 4514 (del más específico al más general).
function issuerName(x509) {
  return x509.issuer.split('\n').filter(Boolean).reverse().map(rdn => {
    const i = rdn.indexOf('='); const k = rdn.slice(0, i), v = rdn.slice(i + 1);
    return `${k}=${v.replace(/([,+"\\<>;])/g, '\\$1').replace(/^([ #])/, '\\$1').replace(/ $/, '\\ ')}`;
  }).join(',');
}

// Firma el XML (raíz con un solo espacio de nombres, ya en forma canónica).
// Devuelve el XML con <ds:Signature> como último hijo de la raíz.
export function signEnveloped(xml, { key, cert }, { now = Date.now(), id } = {}) {
  const m = /^<([\w-]+):([\w-]+) xmlns:([\w-]+)="([^"]+)">/.exec(xml);
  if (!m) throw new Error('XML a firmar sin espacio de nombres en la raíz');
  const [, rootPrefix, rootName, nsPrefix, nsUri] = m;
  const closeTag = `</${rootPrefix}:${rootName}>`;
  if (!xml.endsWith(closeTag)) throw new Error('XML a firmar mal formado');
  const sigId = id || `Signature-${crypto.randomUUID()}`;
  const x509 = new crypto.X509Certificate(cert);
  const keyType = key.asymmetricKeyType;
  const sigAlg = keyType === 'ec' ? 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256' : 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
  // Espacios de nombres visibles en los nodos firmados (C14N inclusiva), por orden de prefijo.
  const nsDecl = [['ds', NS_DS], [nsPrefix, nsUri], ['xades', NS_XADES]].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([p, u]) => ` xmlns:${p}="${u}"`).join('');
  const signingTime = new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const serial = BigInt('0x' + x509.serialNumber).toString();
  const signedPropsInner =
    '<xades:SignedSignatureProperties>' +
      `<xades:SigningTime>${signingTime}</xades:SigningTime>` +
      '<xades:SigningCertificate><xades:Cert><xades:CertDigest>' +
        `<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod><ds:DigestValue>${digest('sha256', cert)}</ds:DigestValue>` +
      '</xades:CertDigest><xades:IssuerSerial>' +
        `<ds:X509IssuerName>${textEsc(issuerName(x509))}</ds:X509IssuerName><ds:X509SerialNumber>${serial}</ds:X509SerialNumber>` +
      '</xades:IssuerSerial></xades:Cert></xades:SigningCertificate>' +
      '<xades:SignaturePolicyIdentifier><xades:SignaturePolicyId>' +
        `<xades:SigPolicyId><xades:Identifier>${POLICY.id}</xades:Identifier></xades:SigPolicyId>` +
        `<xades:SigPolicyHash><ds:DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></ds:DigestMethod><ds:DigestValue>${POLICY.sha1}</ds:DigestValue></xades:SigPolicyHash>` +
        `<xades:SigPolicyQualifiers><xades:SigPolicyQualifier><xades:SPURI>${POLICY.url}</xades:SPURI></xades:SigPolicyQualifier></xades:SigPolicyQualifiers>` +
      '</xades:SignaturePolicyId></xades:SignaturePolicyIdentifier>' +
    '</xades:SignedSignatureProperties>';
  const propsId = `${sigId}-SignedProperties`;
  const signedPropsC14n = `<xades:SignedProperties${nsDecl} Id="${propsId}">${signedPropsInner}</xades:SignedProperties>`;
  const signedInfoInner =
    `<ds:CanonicalizationMethod Algorithm="${C14N}"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="${sigAlg}"></ds:SignatureMethod>` +
    `<ds:Reference Id="${sigId}-Ref0" URI="">` +
      '<ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform></ds:Transforms>' +
      `<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod><ds:DigestValue>${digest('sha256', xml)}</ds:DigestValue>` +
    '</ds:Reference>' +
    `<ds:Reference Type="http://uri.etsi.org/01903#SignedProperties" URI="#${propsId}">` +
      `<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod><ds:DigestValue>${digest('sha256', signedPropsC14n)}</ds:DigestValue>` +
    '</ds:Reference>';
  const signedInfoC14n = `<ds:SignedInfo${nsDecl}>${signedInfoInner}</ds:SignedInfo>`;
  const signature = crypto.sign('sha256', Buffer.from(signedInfoC14n), keyType === 'ec' ? { key, dsaEncoding: 'ieee-p1363' } : key);
  const sigXml =
    `<ds:Signature xmlns:ds="${NS_DS}" xmlns:xades="${NS_XADES}" Id="${sigId}">` +
      `<ds:SignedInfo>${signedInfoInner}</ds:SignedInfo>` +
      `<ds:SignatureValue>${b64(signature)}</ds:SignatureValue>` +
      `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${b64(cert)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
      `<ds:Object><xades:QualifyingProperties Target="#${sigId}"><xades:SignedProperties Id="${propsId}">${signedPropsInner}</xades:SignedProperties></xades:QualifyingProperties></ds:Object>` +
    '</ds:Signature>';
  return xml.slice(0, -closeTag.length) + sigXml + closeTag;
}

// Firmador para el Durable Object (binding env.XADES en Kouzina Local).
export function createXadesSigner({ pfxPath, passphrase }, readFile) {
  let material = null;
  const load = () => material || (material = readPfx(readFile(pfxPath), passphrase || ''));
  return {
    sign(xml, opts) { return signEnveloped(xml, load(), opts); },
    subject() { const x = new crypto.X509Certificate(load().cert); return x.subject.replace(/\n/g, ', '); }
  };
}
