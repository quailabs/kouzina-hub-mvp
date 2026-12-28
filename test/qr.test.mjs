// Pruebas de los códigos QR (public/qr.js): lo que se dibuja lo lee el mismo lector que usa la
// app con la cámara (public/vendor/jsqr.js), en todos los tamaños. Uso: node test/qr.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const window = {}; vm.runInNewContext(read('public/qr.js'), { window, TextEncoder, encodeURIComponent });
const { matrix, src } = window.KouzinaQr;
const reader = { exports:{} }; vm.runInNewContext(read('public/vendor/jsqr.js'), { module:reader, exports:reader.exports, self:{}, window:{} });
const jsQR = reader.exports.default || reader.exports;

// Lo pinta en blanco y negro, a `scale` puntos por cuadro y con el margen, y lo lee como una cámara.
function scan(text, { scale = 3, damage = null } = {}) {
  const m = matrix(text), n = m.length + 8, size = n * scale, pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  if (damage) damage(m);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (m[Math.floor(y / scale) - 4]?.[Math.floor(x / scale) - 4]) pixels.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
  const found = jsQR(pixels, size, size, { inversionAttempts:'dontInvert' });
  return { text:found && Buffer.from(found.binaryData).toString('utf8'), version:(m.length - 17) / 4 };
}

// ── 1. Lo que lleva Kouzina: enlace de mesa, QR tributario y número de tarjeta ──
{
  for (const text of [
    'http://192.168.1.20:9101/?shop=los-portales&pedido=1&mesa=M2',
    'https://prewww2.aeat.es/wlpl/TIKE-CONT/ValidarQR?nif=B12345674&numserie=A-2026-000123&fecha=28-12-2026&importe=1234.56',
    'KZ-7F3A-91C2-55D0', 'Mesa Ñandú · té, café y crêpe 🥞', 'a'
  ]) assert.equal(scan(text).text, text);
}

// ── 2. De los pequeños a los grandes, con el texto más corto y el más largo de cada uno ──
{
  // Bytes que caben en cada versión con el nivel M, según la norma.
  const MOST = { 1:14, 2:26, 6:106, 7:122, 9:180, 10:213, 13:331, 14:362, 20:666, 27:1125, 32:1538, 40:2331 };
  for (const [version, most] of Object.entries(MOST)) {
    const text = Array.from({ length:most }, (_, i) => String.fromCharCode(33 + (i * 31 + Number(version)) % 90)).join('');
    assert.deepEqual(scan(text, { scale:2 }), { text, version:Number(version) });
    if (most < 2331) assert.equal((matrix(text + 'x').length - 17) / 4, Number(version) + 1, `un byte más pasa de la versión ${version}`);
  }
  assert.throws(() => matrix('x'.repeat(2332)), /no cabe/);
}

// ── 3. Un QR manchado se sigue leyendo (corrección M: hasta un 15 %) ──
{
  const text = 'https://ejemplo.es/?shop=los-portales&pedido=1&mesa=T10';
  assert.equal(scan(text, { damage:m => { for (let y = 12; y < 17; y++) for (let x = 12; x < 17; x++) m[y][x] = true; } }).text, text);
}

// ── 4. La imagen es propia: ni pide nada fuera ni rompe el HTML ──
{
  const image = src('https://ejemplo.es/?a=1&b="<x>"');
  assert.match(image, /^data:image\/svg\+xml,/); assert.ok(!/["<>]/.test(image));
  assert.match(decodeURIComponent(image), /^data:image\/svg\+xml,<svg [^>]*viewBox="0 0 (\d+) \1"/);
  for (const f of ['public/app.js', 'public/loyalty.js', 'public/tarjeta.html', 'public/index.html']) assert.ok(!/qrserver|chart\.googleapis/.test(read(f)), `${f} no usa un servicio de QR de fuera`);
}
console.log('qr.test.mjs: todo correcto');
