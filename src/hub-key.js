// Clave de sincronización propia de cada local.
// Se calcula con la clave maestra de la nube (KOUZINA_HUB_SECRET) y el identificador
// del local. Así el ordenador de un restaurante lleva una clave que solo abre SU
// local: la maestra no sale de la nube ni de la fábrica de ejecutables.
export async function hubKeyFor(master, shop) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(String(master)), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`kouzina-local:${shop}`)));
  return `kl1_${btoa(String.fromCharCode(...mac)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}
const sameText = (a, b) => { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; };
// Vale la clave propia del local o la maestra (los servidores ya instalados la usan).
export async function hubKeyValid(given, master, shop) {
  const g = String(given || ''), m = String(master || '');
  if (!g || !m) return false;
  return sameText(g, m) || sameText(g, await hubKeyFor(m, shop));
}
