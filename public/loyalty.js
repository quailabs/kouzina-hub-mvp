// Kouzina Hub · Tarjeta de fidelidad (Marketing).
// - Cliente: /tarjeta?shop=<local> (pública, sin contraseña; también /?shop=…&fidelidad=1) → alta anónima («Cliente X25K») y tarjeta larga en el
//   móvil (logo del local de fondo atenuado, sellos delante con fecha y hora) + Apple/Google Wallet.
// - Equipo: modal «Fidelidad» para sellar o canjear con el código o la cámara.
// - Owner: pestaña Marketing (programa, diseño, imágenes de Wallet, QR de alta, avisos, clientes).
(() => {
  'use strict';
  const L = {};
  let ctx = null;            // { shop, getState, toast, showModal, closeModal, esc, base }  base = URL pública (nube) para QR e imágenes
  let status = null;         // /api/loyalty/status
  let statusError = '';      // por qué no se pudo leer (p. ej. servidor del local sin nube)
  let members = null;
  let lookup = null;         // tarjeta abierta en el modal de sellado
  let busy = false;
  // Imagen de marca incluida en la app para los locales que ya conocemos: la tarjeta sale
  // con su logo y su emblema sin que nadie tenga que subir nada.
  const BRANDS = { 'los-portales':{ logo:'/brand/los-portales/logo.jpg', emblem:'/brand/los-portales/emblema.png', businessName:'Los Portales' } };
  const brand = () => BRANDS[ctx?.shop] || null;
  let autoBrandTried = false;
  const picked = { full:null, emblem:null }; // archivos elegidos (sobreviven a un repintado)

  const $ = (s, r = document) => r.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const cfgOf = () => ({ stampsRequired:10, reward:'Un café gratis', stampLabel:'Sellos', programName:'Tarjeta de fidelidad', businessName:'', terms:'Un sello por consumición. Al completar la tarjeta, el premio se canjea en el local. No acumulable a otras ofertas.', colors:{ background:'#A8322A', foreground:'#FBF3E4', label:'#F2D7A6' }, assets:{}, stats:{}, messages:[], ...(ctx.getState().loyalty || {}) });
  const cardKey = () => `kouzina:${ctx.shop}:loyalty-card`;
  const pinKey = () => `kouzina:${ctx.shop}:loyalty-pin`;
  const api = (p) => `${location.origin}/api/loyalty/${p}${p.includes('?') ? '&' : '?'}shop=${encodeURIComponent(ctx.shop)}`;
  async function call(p, { method = 'GET', body, raw } = {}) {
    const headers = { 'x-loyalty-pin':localStorage.getItem(pinKey()) || '' };
    if (body && !raw) headers['content-type'] = 'application/json';
    const res = await fetch(api(p), { method, headers, body:raw ? body : body ? JSON.stringify(body) : undefined, cache:'no-store' });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.error?.includes('PIN')) {
      const pin = prompt('PIN de fidelidad del local');
      if (pin) { localStorage.setItem(pinKey(), pin.replace(/\D/g, '')); return call(p, { method, body, raw }); }
    }
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }
  // Enlace público para los clientes: no pasa por el login del equipo ni por la contraseña de staging.
  const publicCardUrl = () => { const u = new URL('/tarjeta', ctx.base()); u.searchParams.set('shop', ctx.shop); return u.toString(); };
  const fmt = at => new Date(at).toLocaleString('es-ES', { day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit' }).replace(',', ' ·');
  const qrImg = (text, size = 220) => `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=6&data=${encodeURIComponent(text)}`;
  const cupSvg = (color) => `<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M9 15h18v9a8 8 0 0 1-8 8h-2a8 8 0 0 1-8-8z" fill="${color}"/><path d="M27 17h2.5a4 4 0 0 1 0 8H26" fill="none" stroke="${color}" stroke-width="2.6"/><path d="M14 6c-1.6 2 1.6 3.2 0 5.5M19.5 5c-1.6 2 1.6 3.2 0 5.5" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/><path d="M7 34h24" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/></svg>`;

  // ───────────── tarjeta larga (HTML) ─────────────
  const emblemSrc = cfg => brand()?.emblem || (cfg.assets?.logo ? ctx.base() + cfg.assets.logo : '');
  function cardMarkup(card, cfg, { preview = false } = {}) {
    const n = cfg.stampsRequired; const log = card.stampLog || [];
    const full = card.rewardsAvailable > 0;
    const bg = cfg.assets?.background ? `${ctx.base()}${cfg.assets.background}` : '';
    const stamps = Array.from({ length:n }, (_, i) => {
      const at = log[i];
      return `<div class="loy-stamp ${at ? 'is-on' : ''}"><div class="loy-stamp-dot">${at ? cupSvg(cfg.colors.foreground) : `<span>${i === n - 1 ? '🎁' : i + 1}</span>`}</div><small>${at ? esc(fmt(at)) : '&nbsp;'}</small></div>`;
    }).join('');
    return `<article class="loy-card" style="--loy-bg:${esc(cfg.colors.background)};--loy-fg:${esc(cfg.colors.foreground)};--loy-label:${esc(cfg.colors.label)}">
      ${bg ? `<img class="loy-card-bg" src="${esc(bg)}" alt="">` : ''}
      <header class="loy-card-head">${emblemSrc(cfg) ? `<img class="loy-card-emblem" src="${esc(emblemSrc(cfg))}" alt="">` : ''}<div><small>${esc(cfg.programName)}</small><strong>${esc(cfg.businessName || brand()?.businessName || ctx.shop)}</strong></div><div class="loy-count"><small>${esc(cfg.stampLabel)}</small><strong>${card.stamps} / ${n}</strong></div></header>
      <div class="loy-stamps" style="--cols:${n > 12 ? 4 : n > 6 ? 2 : 2}">${stamps}</div>
      ${full ? `<div class="loy-reward">🎉 Tienes ${card.rewardsAvailable > 1 ? card.rewardsAvailable + ' premios' : 'premio'}: <strong>${esc(cfg.reward)}</strong>. Enséñala al pagar.</div>` : `<div class="loy-reward is-muted">Con ${n} ${esc(cfg.stampLabel.toLowerCase())}: <strong>${esc(cfg.reward)}</strong></div>`}
      <footer class="loy-card-foot"><div><small>Cliente</small><strong>${esc(card.name || 'Cliente')}</strong></div>${preview ? '<div class="loy-qr loy-qr-fake">QR</div>' : `<div class="loy-qr"><img src="${qrImg(card.serial, 180)}" alt="Código ${esc(card.serial)}"><span>${esc(card.serial)}</span></div>`}</footer>
    </article>`;
  }

  // ───────────── cliente ─────────────
  L.renderCustomer = async function renderCustomer(main) {
    const saved = JSON.parse(localStorage.getItem(cardKey()) || 'null');
    const cfg = cfgOf();
    if (!saved) {
      main.innerHTML = `<section class="loy-page">
        <div class="loy-join">${cardMarkup({ serial:'', name:'Cliente ····', stamps:3, stampLog:[Date.now() - 864e5 * 6, Date.now() - 864e5 * 3, Date.now() - 36e5], rewardsAvailable:0 }, cfg, { preview:true })}
        <form class="panel loy-join-form" data-loy-form="join"><h1 class="page-title" style="font-size:28px">${esc(cfg.programName)}</h1>
        <p class="page-subtitle">Cada consumición suma un sello. Con ${cfg.stampsRequired}: <strong>${esc(cfg.reward)}</strong>. Guárdala en la cartera de tu móvil y te avisaremos de las ofertas.</p>
        <label class="checkbox-line"><input id="loyConsent" type="checkbox" required> Acepto las condiciones de la tarjeta${cfg.terms ? `: <small>${esc(cfg.terms)}</small>` : ''}</label>
        <label class="checkbox-line"><input id="loyMarketing" type="checkbox" checked> Quiero recibir ofertas y novedades (avisos en la tarjeta; se pueden apagar desde la cartera del móvil)</label>
        <button class="btn btn-primary" type="submit" style="width:100%;margin-top:12px">Crear mi tarjeta</button>
        <p class="panel-intro" style="margin-top:10px">Es anónima: no te pedimos nombre, teléfono ni email. Solo guardamos tus sellos con su fecha y hora. Puedes borrarla de tu móvil cuando quieras.</p></form></div></section>`;
      return;
    }
    let data;
    try {
      const res = await fetch(api(`card?serial=${encodeURIComponent(saved.serial)}&token=${encodeURIComponent(saved.token)}`), { cache:'no-store' });
      if (res.status === 404) { localStorage.removeItem(cardKey()); return L.renderCustomer(main); }
      data = await res.json();
    } catch (_) { data = { card:saved.card, config:cfg, wallet:{} }; }
    const c = { ...cfg, ...data.config };
    localStorage.setItem(cardKey(), JSON.stringify({ ...saved, card:data.card }));
    const isApple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
    const appleBtn = data.wallet?.apple ? `<a class="loy-wallet-btn is-apple" href="${api(`pkpass?serial=${saved.serial}&token=${saved.token}`)}"> Añadir a Apple Wallet</a>` : '';
    const googleBtn = data.wallet?.google ? `<button class="loy-wallet-btn is-google" data-action="loy-google">Añadir a Google Wallet</button>` : '';
    main.innerHTML = `<section class="loy-page"><div class="loy-join">${cardMarkup(data.card, c)}
      <div class="loy-side">${isApple ? appleBtn + googleBtn : googleBtn + appleBtn}
      ${!appleBtn && !googleBtn ? '<div class="inline-note"><span>Guarda esta página en tu pantalla de inicio (Compartir › Añadir a pantalla de inicio) para tener tu tarjeta siempre a mano.</span></div>' : ''}
      ${(c.messages || []).length ? `<section class="panel"><h3 style="margin:0 0 6px">Novedades</h3>${c.messages.slice(0, 3).map(m => `<p style="margin:6px 0"><strong>${esc(m.title || '')}</strong> ${esc(m.body)}<br><small style="color:var(--muted)">${esc(fmt(m.at))}</small></p>`).join('')}</section>` : ''}
      ${data.card.lastCycle ? `<details class="panel"><summary>Tarjeta anterior (completada ${esc(fmt(data.card.lastCycle.completedAt))})</summary><ol>${data.card.lastCycle.stamps.map(at => `<li>${esc(fmt(at))}</li>`).join('')}</ol></details>` : ''}
      <p class="panel-intro">Enseña el código QR en caja para sumar sellos.</p></div></div></section>`;
  };

  // ───────────── equipo: sellar y canjear ─────────────
  L.openStamp = function openStamp() {
    lookup = null;
    ctx.showModal(`<div class="modal-head"><div><h2>Tarjeta de fidelidad</h2><p>Escanea el QR de la tarjeta del cliente o escribe su código.</p></div><button class="icon-close" data-action="close-modal">×</button></div>
      <div class="loy-scan"><video id="loyVideo" playsinline muted autoplay hidden></video><p id="loyScanHint" class="panel-intro" hidden>Apunta al QR de la tarjeta del cliente…</p></div>
      <div class="form-row"><div class="form-field"><label for="loyCode">Código de la tarjeta</label><input id="loyCode" autocomplete="off" autocapitalize="characters" placeholder="Ej.: K7M2Q9XA" maxlength="12"></div></div>
      <div class="modal-actions" style="justify-content:flex-start"><button class="btn" data-action="loy-camera">📷 Escanear con la cámara</button><button class="btn" data-action="loy-photo">🖼️ Foto del QR</button><button class="btn btn-primary" data-action="loy-lookup">Buscar</button></div>
      <div id="loyResult"></div>`, true);
    setTimeout(() => $('#loyCode')?.focus(), 50);
  };
  function renderLookup() {
    const box = $('#loyResult'); if (!box || !lookup) return;
    const cfg = cfgOf();
    box.innerHTML = `<section class="panel loy-lookup"><div class="detail-row"><strong>${esc(lookup.name)} · ${esc(lookup.serial)}</strong><span>${lookup.stamps} / ${cfg.stampsRequired} ${esc(cfg.stampLabel.toLowerCase())}</span></div>
      <div class="loy-mini">${Array.from({ length:cfg.stampsRequired }, (_, i) => `<i class="${i < lookup.stamps ? 'is-on' : ''}" title="${lookup.stampLog?.[i] ? esc(fmt(lookup.stampLog[i])) : ''}"></i>`).join('')}</div>
      ${lookup.rewardsAvailable ? `<div class="loy-reward">🎉 Tiene ${lookup.rewardsAvailable} premio(s): <strong>${esc(cfg.reward)}</strong></div>` : ''}
      <div class="modal-actions" style="justify-content:flex-start">${[1, 2, 3].map(n => `<button class="btn btn-primary" data-action="loy-stamp" data-count="${n}">＋${n} sello${n > 1 ? 's' : ''}</button>`).join('')}${lookup.rewardsAvailable ? '<button class="btn" data-action="loy-redeem">🎁 Canjear premio</button>' : ''}</div></section>`;
  }
  // ───────────── escáner de QR ─────────────
  // Cámara en directo si el navegador lo permite (HTTPS o localhost); si no (tablet por
  // http://IP:9101, iPhone antiguo…), foto del QR con la cámara del dispositivo.
  // Lee con BarcodeDetector cuando existe y con jsQR en el resto de navegadores.
  let stream = null, scanning = false, jsqr = null;
  const loadJsQR = () => jsqr || (jsqr = new Promise((ok, ko) => { if (window.jsQR) return ok(window.jsQR); const sc = document.createElement('script'); sc.src = '/vendor/jsqr.js'; sc.onload = () => ok(window.jsQR); sc.onerror = () => { jsqr = null; ko(new Error('No se pudo cargar el lector de QR')); }; document.head.appendChild(sc); }));
  const scanCanvas = document.createElement('canvas');
  async function decodeFrom(src, w, h) {
    if ('BarcodeDetector' in window) {
      try { const codes = await new BarcodeDetector({ formats:['qr_code'] }).detect(src); if (codes[0]?.rawValue) return codes[0].rawValue; } catch (_) {}
    }
    const decode = await loadJsQR();
    const max = 1000, k = Math.min(1, max / Math.max(w, h)); const cw = Math.round(w * k), ch = Math.round(h * k);
    scanCanvas.width = cw; scanCanvas.height = ch;
    const g = scanCanvas.getContext('2d', { willReadFrequently:true }); g.drawImage(src, 0, 0, cw, ch);
    const r = decode(g.getImageData(0, 0, cw, ch).data, cw, ch, { inversionAttempts:'attemptBoth' });
    return r?.data || '';
  }
  L.codeFromScan = function codeFromScan(text) {
    let t = String(text || '').trim();
    try { const u = new URL(t); t = u.searchParams.get('code') || u.searchParams.get('serial') || u.pathname.split('/').filter(Boolean).pop() || t; } catch (_) {}
    return t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  };
  function found(text) {
    const code = L.codeFromScan(text); if (!code) return false;
    const input = $('#loyCode'); if (input) input.value = code;
    stopCamera(); doLookup(); return true;
  }
  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) return pickPhoto();
    const video = $('#loyVideo'); if (!video) return;
    loadJsQR().catch(() => {});
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:{ ideal:'environment' }, width:{ ideal:1280 }, height:{ ideal:720 } }, audio:false });
    } catch (e) { ctx.toast('No se pudo abrir la cámara. Prueba con una foto del QR.', true); return pickPhoto(); }
    video.srcObject = stream; video.hidden = false; $('#loyScanHint')?.removeAttribute('hidden');
    try { await video.play(); } catch (_) {}
    scanning = true;
    const tick = async () => {
      if (!scanning || !document.body.contains(video)) return stopCamera();
      if (video.readyState >= 2 && video.videoWidth) {
        const text = await decodeFrom(video, video.videoWidth, video.videoHeight).catch(() => '');
        if (text && found(text)) return;
      }
      setTimeout(tick, 180);
    };
    tick();
  }
  function pickPhoto() {
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/*'; input.setAttribute('capture', 'environment');
    input.onchange = async () => {
      const file = input.files?.[0]; if (!file) return;
      try {
        const url = URL.createObjectURL(file); const img = await loadImg(url); URL.revokeObjectURL(url);
        const text = await decodeFrom(img, img.naturalWidth, img.naturalHeight);
        if (!text || !found(text)) ctx.toast('No encuentro el QR en la foto. Acércate un poco más o escribe el código.', true);
      } catch (e) { ctx.toast(e.message || 'No se pudo leer la foto', true); }
    };
    input.click();
  }
  function stopCamera() { scanning = false; stream?.getTracks().forEach(t => t.stop()); stream = null; const v = $('#loyVideo'); if (v) { v.hidden = true; v.srcObject = null; } $('#loyScanHint')?.setAttribute('hidden', ''); }
  async function doLookup() {
    const code = L.codeFromScan($('#loyCode')?.value); if (!code) return;
    try { lookup = (await call(`lookup?code=${encodeURIComponent(code)}`)).card; renderLookup(); }
    catch (e) { ctx.toast(e.message, true); }
  }

  // ───────────── imágenes para Wallet (canvas) ─────────────
  const loadImg = src => new Promise((ok, ko) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => ok(i); i.onerror = ko; i.src = src; });
  const toBlob = cv => new Promise(ok => cv.toBlob(ok, 'image/png'));
  function drawCover(g, img, w, h, focusY = .5) {
    const s = Math.max(w / img.width, h / img.height); const dw = img.width * s, dh = img.height * s;
    g.drawImage(img, (w - dw) / 2, (h - dh) * focusY, dw, dh);
  }
  function drawCup(g, x, y, size, color) {
    const k = size / 40; g.save(); g.translate(x - size / 2, y - size / 2); g.scale(k, k);
    g.fillStyle = color; g.strokeStyle = color; g.lineCap = 'round';
    g.beginPath(); g.moveTo(9, 15); g.lineTo(27, 15); g.lineTo(27, 24); g.arc(19, 24, 8, 0, Math.PI, false); g.closePath(); g.fill();
    g.lineWidth = 2.6; g.beginPath(); g.moveTo(27, 17); g.lineTo(29.5, 17); g.arc(29.5, 21, 4, -Math.PI / 2, Math.PI / 2); g.lineTo(26, 25); g.stroke();
    g.lineWidth = 2; for (const sx of [14, 19.5]) { g.beginPath(); g.moveTo(sx, 6); g.bezierCurveTo(sx - 2, 8, sx + 2, 9, sx, 11.5); g.stroke(); }
    g.lineWidth = 2.4; g.beginPath(); g.moveTo(7, 34); g.lineTo(31, 34); g.stroke(); g.restore();
  }
  // Tira de Apple Wallet (375×123 pt, a @3x) con el logo en gris de fondo y los sellos delante.
  function drawStrip(bgImg, n, filled, colors, reward = false) {
    const W = 1125, H = 369; const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
    g.fillStyle = '#EFE9DF'; g.fillRect(0, 0, W, H);
    // Logo a todo color pero atenuado (menos opacidad), para que los sellos se lean bien.
    if (bgImg) { g.globalAlpha = .38; drawCover(g, bgImg, W, H, .42); g.globalAlpha = 1; }
    const cols = n <= 6 ? n : Math.ceil(n / 2); const rows = n <= 6 ? 1 : 2;
    const cell = Math.min((W - 80) / cols, (H - 40) / rows); const r = cell * .36;
    const x0 = (W - cols * cell) / 2 + cell / 2; const y0 = (H - rows * cell) / 2 + cell / 2;
    for (let i = 0; i < n; i++) {
      const x = x0 + (i % cols) * cell, y = y0 + Math.floor(i / cols) * cell; const on = i < filled;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
      if (on) { g.fillStyle = colors.background; g.fill(); drawCup(g, x, y + r * .05, r * 1.25, colors.foreground); }
      else { g.fillStyle = 'rgba(255,255,255,.55)'; g.fill(); g.setLineDash([10, 8]); g.lineWidth = 5; g.strokeStyle = 'rgba(40,30,28,.55)'; g.stroke(); g.setLineDash([]);
        if (i === n - 1) { g.font = `${r * .9}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('🎁', x, y + 2); }
        else { g.fillStyle = 'rgba(40,30,28,.5)'; g.font = `700 ${r * .7}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(i + 1), x, y + 2); } }
    }
    if (reward) { g.fillStyle = 'rgba(0,0,0,.08)'; g.fillRect(0, 0, W, H); }
    return cv;
  }
  function drawEmblem(img, size, round = false) {
    const cv = document.createElement('canvas'); cv.width = size; cv.height = size; const g = cv.getContext('2d');
    if (round) { g.beginPath(); g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); g.clip(); }
    drawCover(g, img, size, size, .5); return cv;
  }
  async function generateAssets(fullFile, emblemFile) {
    const cfg = cfgOf();
    const fullUrl = fullFile ? URL.createObjectURL(fullFile) : cfg.assets?.background ? ctx.base() + cfg.assets.background : brand() ? brand().logo : null;
    if (!fullUrl) throw new Error('Sube primero el logo del local.');
    const full = await loadImg(fullUrl);
    const emblem = emblemFile ? await loadImg(URL.createObjectURL(emblemFile)) : brand() ? await loadImg(brand().emblem) : full;
    const uploads = [];
    if (fullFile || !cfg.assets?.background) { const cv = document.createElement('canvas'); const s = Math.min(1, 1400 / Math.max(full.width, full.height)); cv.width = Math.round(full.width * s); cv.height = Math.round(full.height * s); cv.getContext('2d').drawImage(full, 0, 0, cv.width, cv.height); uploads.push(['kind=background', cv]); }
    uploads.push(['kind=icon', drawEmblem(emblem, 174)], ['kind=logo', drawEmblem(emblem, 150, true)]);
    for (let i = 0; i <= cfg.stampsRequired; i++) uploads.push([`kind=strip&n=${i}`, drawStrip(full, cfg.stampsRequired, i, cfg.colors, i === cfg.stampsRequired)]);
    let done = 0;
    for (const [q, cv] of uploads) { await call(`asset?${q}`, { method:'PUT', body:await toBlob(cv), raw:true }); done++; const el = $('#loyAssetProgress'); if (el) el.textContent = `Subiendo imágenes… ${done}/${uploads.length}`; }
  }

  // ───────────── Owner: Marketing ─────────────
  L.renderMarketing = async function renderMarketing(main) {
    const cfg = cfgOf();
    if (brand() && !cfg.assets?.strips?.length && !autoBrandTried && !busy) { autoBrandTried = true; setTimeout(() => runGenerate(true), 0); }
    const w = status?.wallet || {};
    const demo = { serial:'X25KM7QA', name:'Cliente X25K', stamps:4, stampLog:[Date.now() - 864e5 * 9, Date.now() - 864e5 * 6, Date.now() - 864e5 * 2, Date.now() - 36e5 * 2], rewardsAvailable:0 };
    const st = cfg.stats || {};
    const today = new Date().toISOString().slice(0, 10);
    const sentToday = (cfg.messages || []).filter(m => new Date(m.at).toISOString().slice(0, 10) === today).length;
    main.innerHTML = `
      <div class="page-head"><div><div class="page-kicker">Marketing</div><h1 class="page-title">Tarjeta de fidelidad</h1><p class="page-subtitle">La tarjeta de los ${cfg.stampsRequired} sellos en el móvil del cliente, en Apple Wallet y Google Wallet. Sin app y sin tarjetas de papel. Desde aquí envías avisos de ofertas a todos los que la tienen.</p></div>
      <div class="head-actions"><button class="btn" data-action="loy-open-stamp">⭐ Sellar tarjeta</button><button class="btn btn-primary" data-action="loy-qr">▦ QR para que se apunten</button></div></div>
      <div class="summary-grid">${[['Clientes', st.members || 0], ['Sellos puestos', st.stamps || 0], ['Premios ganados', st.rewards || 0], ['Premios canjeados', st.redeemed || 0]].map(([k, v]) => `<div class="summary-card"><div><span>${k}</span><strong>${v}</strong></div></div>`).join('')}</div>
      ${statusError ? `<div class="inline-note">⚠️ <span>${esc(statusError)} ${/nube/i.test(statusError) ? 'En el ordenador del servidor: <strong>Configuración → Hardware e impresoras → Conexión con la nube y AEAT</strong>, pon la dirección de la nube y la clave de sincronización, guarda y reinicia Kouzina Local.' : ''}</span></div>` : ''}
      <div class="loy-admin">
        <section class="panel"><h3 style="margin-top:0">Programa</h3>
          <label class="checkbox-line"><input id="loyEnabled" type="checkbox" ${cfg.enabled ? 'checked' : ''}> Tarjeta activa (los clientes pueden apuntarse)</label>
          <div class="form-row"><div class="form-field"><label>Nombre del local</label><input id="loyBusiness" maxlength="40" value="${esc(cfg.businessName || brand()?.businessName || '')}" placeholder="Los Portales"></div><div class="form-field"><label>Nombre de la tarjeta</label><input id="loyProgram" maxlength="40" value="${esc(cfg.programName)}"></div></div>
          <div class="loy-row3"><div class="form-field"><label>Sellos para el premio</label><input id="loyStamps" type="number" min="3" max="20" value="${cfg.stampsRequired}"></div><div class="form-field"><label>Premio</label><input id="loyReward" maxlength="60" value="${esc(cfg.reward)}"></div><div class="form-field"><label>Nombre de los sellos</label><input id="loyLabel" maxlength="20" value="${esc(cfg.stampLabel)}"></div></div>
          <div class="form-field"><label>Condiciones</label><textarea id="loyTerms" rows="3" maxlength="600">${esc(cfg.terms || '')}</textarea></div>
          <div class="form-field"><label>PIN del equipo para sellar (opcional, 4–8 cifras)</label><input id="loyPin" inputmode="numeric" maxlength="8" placeholder="${status?.pinSet ? 'Hay un PIN puesto · escribe uno nuevo para cambiarlo' : 'Sin PIN'}"></div>
          <button class="btn btn-primary" data-action="loy-save">Guardar programa</button>
          <details class="loy-more"><summary>Cambiar logo y colores</summary>
          <div class="loy-row3"><div class="form-field"><label>Color principal</label><input id="loyBg" type="color" value="${esc(cfg.colors.background)}"></div><div class="form-field"><label>Texto</label><input id="loyFg" type="color" value="${esc(cfg.colors.foreground)}"></div><div class="form-field"><label>Etiquetas</label><input id="loyLbl" type="color" value="${esc(cfg.colors.label)}"></div></div>
          <p class="panel-intro">Casi nunca hace falta. El logo va de fondo, atenuado para que se lean los sellos; el emblema es el icono de la notificación y de la tarjeta. Al elegirlos se regeneran las imágenes de Wallet; los colores se aplican al pulsar «Guardar programa».</p>
          <div class="form-row"><div class="form-field"><label>Logo completo</label><button class="btn btn-small" data-action="loy-pick" data-kind="full">Elegir imagen…</button></div><div class="form-field"><label>Emblema (opcional)</label><button class="btn btn-small" data-action="loy-pick" data-kind="emblem">Elegir imagen…</button></div></div>
          <button class="btn" data-action="loy-assets">🎨 Generar imágenes de la tarjeta</button> <span id="loyAssetProgress" class="panel-intro"></span>
          ${cfg.assets?.strips?.length ? `<div class="loy-strip-preview"><img src="${esc(ctx.base() + cfg.assets.strips[Math.min(4, cfg.stampsRequired)])}" alt="Tira de Apple Wallet con 4 sellos"></div>` : ''}
          </details>
        </section>
        <section class="loy-preview"><div class="panel-intro" style="margin-bottom:8px">Vista previa (así la ve el cliente)</div>${cardMarkup(demo, cfg, { preview:true })}</section>
      </div>
      <section class="panel"><h3 style="margin-top:0">Avisos a los clientes</h3>
        <p class="panel-intro">El mensaje aparece en la tarjeta y como notificación en el móvil de quien tenga avisos activados. Máximo 3 al día (${sentToday}/3 hoy).</p>
        <div class="form-row"><div class="form-field"><label>Título</label><input id="loyMsgTitle" maxlength="60" placeholder="Viernes de tapas"></div><div class="form-field" style="flex:2"><label>Mensaje</label><input id="loyMsgBody" maxlength="300" placeholder="2x1 en cañas de 19 a 21 h. ¡Te esperamos!"></div></div>
        <button class="btn btn-primary" data-action="loy-broadcast" ${sentToday >= 3 ? 'disabled' : ''}>📣 Enviar a todos</button>
        ${(cfg.messages || []).length ? `<div class="management-table-wrap" style="margin-top:12px"><table class="management-table"><thead><tr><th>Fecha</th><th>Mensaje</th><th>Apple</th><th>Google</th></tr></thead><tbody>${cfg.messages.slice(0, 10).map(m => `<tr><td>${esc(fmt(m.at))}</td><td><strong>${esc(m.title || '')}</strong> ${esc(m.body)}</td><td>${m.apple || 0} enviados${m.appleFailed ? ` · ${m.appleFailed} fallidos` : ''}</td><td>${esc(m.google || '—')}</td></tr>`).join('')}</tbody></table></div>` : ''}
      </section>
      <section class="panel"><h3 style="margin-top:0">Conexión con Wallet</h3>
        <div class="loy-status">${[['Apple Wallet', w.apple], ['Avisos en iPhone (APNs)', w.applePush], ['Google Wallet', w.google]].map(([k, ok]) => `<span class="management-status ${ok ? 'is-ok' : 'is-alert'}">${ok ? '✓' : '✗'} ${k}</span>`).join(' ')}</div>
        <p class="panel-intro">Enlace público para los clientes (sin contraseña): <a href="${esc(publicCardUrl())}" target="_blank" rel="noopener">${esc(publicCardUrl())}</a></p>
        <p class="panel-intro">${w.apple && w.google ? 'Todo listo.' : `Falta conectar ${[!w.apple && 'Apple Wallet (certificado del Pass Type ID)', !w.applePush && w.apple && 'los avisos de iPhone (APNS_CERT)', !w.google && 'Google Wallet (cuenta de emisor y cuenta de servicio)'].filter(Boolean).join(' y ')}. Mientras tanto el cliente usa la tarjeta en el navegador y puede añadirla a la pantalla de inicio. Pasos en docs/FIDELIDAD.md.`}</p>
      </section>
      <section class="panel"><div class="detail-row"><h3 style="margin:0">Clientes</h3><button class="btn btn-small" data-action="loy-members">${members ? '↻ Actualizar' : 'Ver clientes'}</button></div>
        ${members ? (members.length ? `<div class="management-table-wrap"><table class="management-table"><thead><tr><th>Cliente</th><th>Código</th><th>Sellos</th><th>Último sello</th><th>Premios</th><th>Wallet</th></tr></thead><tbody>${members.map(m => `<tr><td>${esc(m.name)}</td><td>${esc(m.serial)}</td><td>${m.stamps} / ${m.stampsRequired}</td><td>${m.stampLog?.length ? esc(fmt(m.stampLog[m.stampLog.length - 1])) : '—'}</td><td>${m.rewardsAvailable} pend. · ${m.rewardsRedeemed} canj.</td><td>${m.wallet.apple ? 'Apple ' : ''}${m.wallet.google ? 'Google' : ''}${!m.wallet.apple && !m.wallet.google ? 'Web' : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state">Todavía no se ha apuntado nadie.</div>') : ''}
      </section>`;
    if (!status && !statusError) { try { status = await call('status'); } catch (e) { statusError = e.message || 'No se pudo conectar con la tarjeta de fidelidad'; } L.renderMarketing(main); }
  };

  // ───────────── eventos ─────────────
  document.addEventListener('submit', async event => {
    if (event.target.dataset.loyForm !== 'join') return;
    event.preventDefault(); if (busy) return; busy = true;
    try {
      const res = await fetch(api('join'), { method:'POST', headers:{ 'content-type':'application/json' }, body:JSON.stringify({ consent:$('#loyConsent').checked, marketing:$('#loyMarketing').checked }) });
      const data = await res.json(); if (!res.ok) throw new Error(data.error);
      localStorage.setItem(cardKey(), JSON.stringify({ serial:data.card.serial, token:data.token, card:data.card }));
      L.renderCustomer($('#main'));
    } catch (e) { ctx.toast(e.message || 'No se pudo crear la tarjeta', true); }
    busy = false;
  });
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'loyCode') doLookup(); });
  async function runGenerate(auto = false) {
    if (busy) return; busy = true;
    try {
      const el = $('#loyAssetProgress'); if (auto && el) el.textContent = 'Preparando la tarjeta con el logo del local…';
      await generateAssets(picked.full, picked.emblem);
      picked.full = null; picked.emblem = null;
      ctx.toast(auto ? 'Tarjeta lista con el logo del local.' : 'Imágenes de la tarjeta generadas.');
      L.renderMarketing($('#main'));
    } catch (e) { ctx.toast(e.message || 'No se pudieron generar las imágenes', true); const el = $('#loyAssetProgress'); if (el) el.textContent = ''; }
    busy = false;
  }
  // Al elegir el logo (o el emblema) se generan las imágenes en el momento, sin más pasos.
  // El selector vive fuera de la pantalla que se repinta: si la app se redibuja
  // mientras está abierto, la imagen elegida no se pierde.
  function pickImage(kind) {
    document.querySelectorAll('input[data-loy-picker]').forEach(el => el.remove());
    const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/png,image/jpeg,image/webp'; input.hidden = true; input.dataset.loyPicker = '';
    document.body.appendChild(input);
    input.addEventListener('change', () => { const file = input.files?.[0]; input.remove(); if (file) imagePicked(kind, file); }, { once:true });
    input.click();
  }
  function imagePicked(kind, file) {
    picked[kind] = file;
    const el = $('#loyAssetProgress'); if (el) el.textContent = `Elegido: ${file.name}. Generando…`;
    if (picked.full || cfgOf().assets?.background || brand()) runGenerate();
    else if (el) el.textContent = `Elegido: ${file.name}. Ahora elige el logo completo.`;
  }
  L.handle = async function handle(btn) {
    const a = btn.dataset.action; if (!a?.startsWith('loy-')) return false;
    const main = $('#main');
    try {
      if (a === 'loy-open-stamp') L.openStamp();
      else if (a === 'loy-pick') pickImage(btn.dataset.kind === 'emblem' ? 'emblem' : 'full');
      else if (a === 'loy-camera') startCamera();
      else if (a === 'loy-photo') pickPhoto();
      else if (a === 'loy-lookup') doLookup();
      else if (a === 'loy-stamp' && lookup) { btn.disabled = true; const r = await call('stamp', { method:'POST', body:{ code:lookup.serial, count:Number(btn.dataset.count) } }); lookup = r.card; renderLookup(); ctx.toast(r.earned ? `🎉 ¡Tarjeta completa! ${lookup.name} gana: ${cfgOf().reward}` : `Sello puesto a ${lookup.name}.`); }
      else if (a === 'loy-redeem' && lookup) { const r = await call('redeem', { method:'POST', body:{ code:lookup.serial } }); lookup = r.card; renderLookup(); ctx.toast('Premio canjeado.'); }
      else if (a === 'loy-google') { const s = JSON.parse(localStorage.getItem(cardKey()) || 'null'); const res = await fetch(api(`google?serial=${s.serial}&token=${s.token}`)); const d = await res.json(); if (!res.ok) throw new Error(d.error); location.href = d.saveUrl; }
      else if (a === 'loy-save') {
        const body = { enabled:$('#loyEnabled').checked, businessName:$('#loyBusiness').value, programName:$('#loyProgram').value, stampsRequired:Number($('#loyStamps').value), reward:$('#loyReward').value, stampLabel:$('#loyLabel').value, terms:$('#loyTerms').value, colors:{ background:$('#loyBg').value, foreground:$('#loyFg').value, label:$('#loyLbl').value } };
        const pin = $('#loyPin').value.trim(); if (pin) body.pin = pin;
        const prev = cfgOf();
        const r = await call('config', { method:'PUT', body });
        if (pin) localStorage.setItem(pinKey(), pin.replace(/\D/g, ''));
        status = null; ctx.toast(`Programa guardado.${r.google && r.google !== 'ok' ? ' Google Wallet: ' + r.google : ''}`);
        const needsArt = prev.assets?.background && (prev.stampsRequired !== r.config.stampsRequired || prev.colors.background !== r.config.colors.background || prev.colors.foreground !== r.config.colors.foreground);
        if (needsArt) { ctx.toast('Regenerando las imágenes con los sellos…'); await generateAssets(null, null); ctx.toast('Imágenes actualizadas.'); }
      }
      else if (a === 'loy-assets') { btn.disabled = true; await runGenerate(); }
      else if (a === 'loy-broadcast') {
        const body = { title:$('#loyMsgTitle').value, body:$('#loyMsgBody').value };
        if (!body.body.trim()) { ctx.toast('Escribe el mensaje.', true); return true; }
        if (!confirm(`¿Enviar este aviso a todos los clientes con la tarjeta?\n\n${body.title}\n${body.body}`)) return true;
        btn.disabled = true; const r = await call('broadcast', { method:'POST', body });
        ctx.toast(`Aviso enviado. iPhone: ${r.message.apple}. Google: ${r.message.google || 'no configurado'}.`);
      }
      else if (a === 'loy-members') { members = (await call('members')).members; L.renderMarketing(main); }
      else if (a === 'loy-qr') {
        const u = publicCardUrl();
        ctx.showModal(`<div class="modal-head"><div><h2>QR · Tarjeta de fidelidad</h2><p>Ponlo en la barra, en las mesas o en el tique.</p></div><button class="icon-close" data-action="close-modal">×</button></div><div class="qr-layout"><div class="qr-image-wrap"><img src="${qrImg(u.toString(), 360)}" alt="QR para apuntarse"></div><div><p class="panel-intro"><strong>¡Pide tu tarjeta de ${esc(cfgOf().stampsRequired)} sellos!</strong> Escanea y guárdala en tu móvil. No hace falta dar ningún dato.</p><div class="qr-url">${esc(u.toString())}</div><div class="modal-actions"><button class="btn" data-action="copy-qr" data-url="${esc(u.toString())}">Copiar enlace</button><button class="btn btn-primary" data-action="print-qr">Imprimir QR</button></div></div></div>`, true);
      }
    } catch (e) { ctx.toast(e.message, true); btn.disabled = false; }
    return true;
  };
  L.init = c => { ctx = c; };
  L.stopCamera = stopCamera;
  window.KouzinaLoyalty = L;
})();
