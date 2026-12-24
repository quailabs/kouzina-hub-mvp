// Imágenes de marca sin dependencias: lee PNG, cambia el tamaño y escribe PNG, el
// .ico de Windows, el .icns de Mac y el logo en blanco y negro del tique.
import fs from 'node:fs';
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// → { width, height, data } con 4 bytes por punto (RGBA).
export function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('la imagen tiene que ser PNG');
  let at = 8, head = null, palette = null, alpha = null;
  const idat = [];
  while (at < buf.length) {
    const size = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), body = buf.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') head = { width:body.readUInt32BE(0), height:body.readUInt32BE(4), depth:body[8], color:body[9], interlace:body[12] };
    else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') alpha = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    at += size + 12;
  }
  if (!head) throw new Error('el PNG está dañado');
  const { width, height, depth, color } = head;
  if (head.interlace || (depth !== 8 && depth !== 16 && color !== 3 && color !== 0) || width * height > 40e6) throw new Error('guarda la imagen como PNG normal (8 bits, sin entrelazar) y de menos de 40 megapíxeles');
  const channels = { 0:1, 2:3, 3:1, 4:2, 6:4 }[color];
  const bits = channels * depth, stride = Math.ceil(width * bits / 8), bpp = Math.max(1, bits >> 3);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const lines = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], from = y * (stride + 1) + 1, to = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? lines[to + x - bpp] : 0, b = y ? lines[to + x - stride] : 0, c = x >= bpp && y ? lines[to + x - stride - bpp] : 0;
      let p = 0;
      if (filter === 1) p = a; else if (filter === 2) p = b; else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      lines[to + x] = raw[from + x] + p;
    }
  }
  const sample = (y, i) => { // valor de 8 bits del canal i de la fila y
    if (depth === 8) return lines[y * stride + i];
    if (depth === 16) return lines[y * stride + i * 2];
    const v = (lines[y * stride + ((i * depth) >> 3)] >> (8 - depth - ((i * depth) & 7))) & ((1 << depth) - 1);
    return color === 3 ? v : Math.round(v * 255 / ((1 << depth) - 1));
  };
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 4;
    if (color === 3) { const i = sample(y, x); data[o] = palette[i * 3]; data[o + 1] = palette[i * 3 + 1]; data[o + 2] = palette[i * 3 + 2]; data[o + 3] = alpha && i < alpha.length ? alpha[i] : 255; }
    else if (channels >= 3) { for (let k = 0; k < 3; k++) data[o + k] = sample(y, x * channels + k); data[o + 3] = channels === 4 ? sample(y, x * 4 + 3) : 255; }
    else { data[o] = data[o + 1] = data[o + 2] = sample(y, x * channels); data[o + 3] = channels === 2 ? sample(y, x * 2 + 1) : 255; }
  }
  return { width, height, data };
}
export const readPng = file => { try { return decodePng(fs.readFileSync(file)); } catch (error) { throw new Error(`${file}: ${error.message}`); } };

const CRC = Uint32Array.from({ length:256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export function encodePng({ width, height, data }) {
  const chunk = (type, body) => { const out = Buffer.alloc(body.length + 12); out.writeUInt32BE(body.length, 0); out.write(type, 4, 'latin1'); body.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) { // filtro «resta con la izquierda»: comprime bien los dibujos
    const to = y * (width * 4 + 1); raw[to] = 1;
    for (let x = 0; x < width * 4; x++) raw[to + 1 + x] = data[y * width * 4 + x] - (x >= 4 ? data[y * width * 4 + x - 4] : 0);
  }
  return Buffer.concat([SIGNATURE, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level:9 })), chunk('IEND', Buffer.alloc(0))]);
}

// Cambia el tamaño haciendo la media de la zona que cubre cada punto (sin halos en los bordes transparentes).
export function resize(img, width, height) {
  const sx = img.width / width, sy = img.height / height, data = Buffer.alloc(width * height * 4);
  const spans = (n, scale, max) => Array.from({ length:n }, (_, i) => {
    let from = i * scale, to = from + scale;
    if (scale < 1) { const mid = (from + to) / 2; from = mid - 0.5; to = mid + 0.5; } // al ampliar, interpola
    const out = [];
    for (let k = Math.floor(from); k < Math.ceil(to); k++) { const w = Math.min(to, k + 1) - Math.max(from, k); if (w > 1e-6) out.push([Math.min(max - 1, Math.max(0, k)), w]); }
    return out;
  });
  const cols = spans(width, sx, img.width), rows = spans(height, sy, img.height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let r = 0, g = 0, b = 0, a = 0, total = 0;
    for (const [py, wy] of rows[y]) for (const [px, wx] of cols[x]) {
      const i = (py * img.width + px) * 4, w = wy * wx, wa = w * img.data[i + 3];
      r += img.data[i] * wa; g += img.data[i + 1] * wa; b += img.data[i + 2] * wa; a += wa; total += w;
    }
    const o = (y * width + x) * 4;
    if (a > 0) { data[o] = Math.round(r / a); data[o + 1] = Math.round(g / a); data[o + 2] = Math.round(b / a); data[o + 3] = Math.round(a / total); }
  }
  return { width, height, data };
}
// Encaja la imagen en un cuadrado, centrada y con fondo transparente.
export function square(img, size) {
  const scale = size / Math.max(img.width, img.height), w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const small = w === img.width && h === img.height ? img : resize(img, w, h);
  if (w === size && h === size) return small;
  const data = Buffer.alloc(size * size * 4), left = (size - w) >> 1, top = (size - h) >> 1;
  for (let y = 0; y < h; y++) small.data.copy(data, ((y + top) * size + left) * 4, y * w * 4, (y + 1) * w * 4);
  return { width:size, height:size, data };
}

// Icono de Windows: cada tamaño va como PNG dentro del .ico (Windows Vista o posterior).
export function encodeIco(img, sizes = [16, 24, 32, 48, 64, 128, 256]) {
  const images = sizes.map(size => ({ size, png:encodePng(square(img, size)) }));
  const head = Buffer.alloc(6 + 16 * images.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    head[at] = size & 255; head[at + 1] = size & 255; // 256 se escribe como 0
    head.writeUInt16LE(1, at + 4); head.writeUInt16LE(32, at + 6); head.writeUInt32LE(png.length, at + 8); head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...images.map(i => i.png)]);
}
// Icono de Mac.
export function encodeIcns(img) {
  const parts = [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]].map(([type, size]) => {
    const png = encodePng(square(img, size)), head = Buffer.alloc(8); head.write(type, 0, 'latin1'); head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const head = Buffer.alloc(8); head.write('icns', 0, 'latin1'); head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

// Logo del tique: 1 bit por punto con tramado, igual que al elegirlo en Hardware e
// impresoras (public/app.js · imageToLogo). Máximo 384 × 320 puntos.
export function ticketLogo(img) {
  const width = Math.max(8, Math.floor(img.width * Math.min(1, 384 / img.width, 320 / img.height) / 8) * 8), height = Math.max(1, Math.round(img.height * width / img.width));
  const small = resize(img, width, height), lum = new Float32Array(width * height);
  for (let i = 0; i < lum.length; i++) {
    const a = small.data[i * 4 + 3] / 255, over = k => small.data[i * 4 + k] * a + 255 * (1 - a), v = 0.299 * over(0) + 0.587 * over(1) + 0.114 * over(2);
    lum[i] = v > 185 ? 255 : v < 70 ? 0 : (v - 70) * 255 / 115;
  }
  const bpr = width / 8, bits = Buffer.alloc(bpr * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, old = lum[i], black = old < 128, err = old - (black ? 0 : 255);
    if (black) bits[y * bpr + (x >> 3)] |= 0x80 >> (x & 7);
    if (x + 1 < width) lum[i + 1] += err * 7 / 16;
    if (y + 1 < height) { if (x > 0) lum[i + width - 1] += err * 3 / 16; lum[i + width] += err * 5 / 16; if (x + 1 < width) lum[i + width + 1] += err / 16; }
  }
  return { width, height, data:bits.toString('base64') };
}
