// Colores de la app a partir del color del cliente. Lo usan la fábrica y el panel (en el navegador).
const parts = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const hex = rgb => `#${rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
export const mix = (a, b, share) => { const x = parts(a), y = parts(b); return hex(x.map((v, i) => v + (y[i] - v) * share)); };
const luminance = c => { const [r, g, b] = parts(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
// Se oscurece lo justo para que el texto blanco encima (y el de color sobre blanco) se lea.
const legible = (color, min) => { let c = color; for (let i = 0; i < 40 && contrast(c, '#ffffff') < min; i++) c = mix(c, '#000000', 0.05); return c; };

export function palette(color) {
  const brand = legible(color.toLowerCase(), 3.5);
  return { brand, dark:legible(mix(brand, '#000000', 0.3), 6), soft:mix(brand, '#ffffff', 0.88) };
}
