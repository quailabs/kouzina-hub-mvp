// Códigos QR hechos en el propio aparato: salen sin internet, y ni los enlaces, ni las facturas,
// ni las tarjetas de los clientes pasan por un servicio de fuera.
// ISO/IEC 18004, modo byte (UTF-8) y corrección de errores M, la misma que lleva el tique.
(() => {
  'use strict';
  // Nivel M, versiones 1 a 40: bytes de corrección en cada bloque y número de bloques.
  const ECC_BYTES = [10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28];
  const BLOCKS = [1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49];

  // Bytes que caben en total (datos y corrección), descontando los dibujos fijos.
  function totalBytes(version) {
    let bits = (16 * version + 128) * version + 64;
    if (version >= 2) { const n = Math.floor(version / 7) + 2; bits -= (25 * n - 10) * n - 55; if (version >= 7) bits -= 36; }
    return Math.floor(bits / 8);
  }
  const dataBytes = version => totalBytes(version) - ECC_BYTES[version - 1] * BLOCKS[version - 1];

  // ── Corrección de errores (Reed-Solomon en GF(256)) ──
  function multiply(a, b) {
    let r = 0;
    for (let i = 7; i >= 0; i--) { r = (r << 1) ^ ((r >>> 7) * 0x11d); r ^= ((b >>> i) & 1) * a; }
    return r;
  }
  function generator(degree) {
    const g = new Array(degree).fill(0); g[degree - 1] = 1;
    for (let i = 0, root = 1; i < degree; i++, root = multiply(root, 2)) for (let j = 0; j < degree; j++) { g[j] = multiply(g[j], root); if (j + 1 < degree) g[j] ^= g[j + 1]; }
    return g;
  }
  function remainder(data, g) {
    const r = new Array(g.length).fill(0);
    for (const byte of data) { const factor = byte ^ r.shift(); r.push(0); g.forEach((c, i) => { r[i] ^= multiply(c, factor); }); }
    return r;
  }

  function encode(text) {
    const bytes = [...new TextEncoder().encode(String(text))];
    const lengthBits = version => (version < 10 ? 8 : 16);
    let version = 1;
    while (version <= 40 && 4 + lengthBits(version) + bytes.length * 8 > dataBytes(version) * 8) version++;
    if (version > 40) throw new Error('El texto no cabe en un código QR');
    const bits = [], push = (value, n) => { for (let i = n - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
    push(4, 4); push(bytes.length, lengthBits(version)); bytes.forEach(b => push(b, 8));
    const capacity = dataBytes(version) * 8;
    push(0, Math.min(4, capacity - bits.length)); push(0, (8 - bits.length % 8) % 8);
    for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
    const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

    // Los bloques se reparten los datos y se escriben entrelazados; los cortos llevan un byte menos.
    const count = BLOCKS[version - 1], ecc = ECC_BYTES[version - 1], total = totalBytes(version), short = count - total % count, size = Math.floor(total / count) - ecc, g = generator(ecc), blocks = [];
    for (let i = 0, at = 0; i < count; i++) { const block = data.slice(at, at += size + (i < short ? 0 : 1)); blocks.push({ block, check:remainder(block, g) }); }
    const out = [];
    for (let i = 0; i <= size; i++) for (const { block } of blocks) if (i < block.length) out.push(block[i]);
    for (let i = 0; i < ecc; i++) for (const { check } of blocks) out.push(check[i]);
    return { version, codewords:out };
  }

  const MASKS = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];

  // Cuanto más baja, mejor lo lee una cámara: sin tiras largas, manchas ni falsas esquinas.
  function penalty(m) {
    const size = m.length, lines = [...m, ...m.map((_, x) => m.map(row => row[x]))];
    let score = 0, dark = 0;
    for (const line of lines) {
      for (let i = 0, run = 0; i < size; i++) { run = i && line[i] === line[i - 1] ? run + 1 : 1; if (run === 5) score += 3; else if (run > 5) score++; }
      const text = `0000${line.map(Number).join('')}0000`;
      for (const corner of ['10111010000', '00001011101']) for (let at = text.indexOf(corner); at >= 0; at = text.indexOf(corner, at + 1)) score += 40;
    }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (m[y][x]) dark++;
      if (x && y && m[y][x] === m[y][x - 1] && m[y][x] === m[y - 1][x] && m[y][x] === m[y - 1][x - 1]) score += 3;
    }
    return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  }

  // Cuadrícula de verdadero (negro) y falso, sin el margen.
  function matrix(text) {
    const { version, codewords } = encode(text), size = version * 4 + 17;
    const grid = Array.from({ length:size }, () => new Array(size).fill(false)), fixed = Array.from({ length:size }, () => new Array(size).fill(false));
    const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) { grid[y][x] = Boolean(dark); fixed[y][x] = true; } };

    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const ring = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, ring !== 2 && ring !== 4); }
    if (version > 1) {
      const n = Math.floor(version / 7) + 2, step = Math.floor((version * 8 + n * 3 + 5) / (n * 4 - 4)) * 2, at = [6, ...Array.from({ length:n - 1 }, (_, i) => size - 7 - (n - 2 - i) * step)];
      at.forEach((cx, i) => at.forEach((cy, j) => {
        if ((!i && !j) || (!i && j === n - 1) || (i === n - 1 && !j)) return; // ahí van las esquinas
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }));
    }
    const drawFormat = mask => {
      let rem = mask; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits = (mask << 10 | rem) ^ 0x5412, bit = i => (bits >>> i) & 1;
      for (let i = 0; i < 6; i++) set(8, i, bit(i));
      set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
      for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
      set(8, size - 8, true);
    };
    drawFormat(0);
    if (version >= 7) {
      let rem = version; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = version << 12 | rem;
      for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, (bits >>> i) & 1); set(b, a, (bits >>> i) & 1); }
    }

    // Los datos van en zigzag, de derecha a izquierda y en columnas de dos.
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
        const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
        if (!fixed[y][x] && i < codewords.length * 8) { grid[y][x] = Boolean((codewords[i >>> 3] >>> (7 - (i & 7))) & 1); i++; }
      }
    }
    const flip = mask => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && !MASKS[mask](x, y)) grid[y][x] = !grid[y][x]; };
    let best = 0, lowest = Infinity;
    for (let mask = 0; mask < 8; mask++) { flip(mask); drawFormat(mask); const p = penalty(grid); if (p < lowest) { lowest = p; best = mask; } flip(mask); }
    flip(best); drawFormat(best);
    return grid;
  }

  // Para <img src>: un dibujo vectorial, nítido a cualquier tamaño, con el margen blanco de la norma.
  function src(text) {
    const m = matrix(text), size = m.length + 8;
    const path = m.map((row, y) => { let d = ''; for (let x = 0; x < row.length; x++) { if (!row[x]) continue; let w = 1; while (row[x + w]) w++; d += `M${x + 4} ${y + 4}h${w}v1h-${w}z`; x += w; } return d; }).join('');
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${size * 8}" height="${size * 8}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path d="${path}"/></svg>`)}`;
  }

  window.KouzinaQr = { matrix, src };
})();
