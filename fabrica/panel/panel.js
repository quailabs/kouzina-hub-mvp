// Panel de la fábrica. Cada cambio se guarda al momento en el nivel abierto (base, tipo o cliente).
import { palette } from '/paleta.mjs';

const $ = (s, root = document) => root.querySelector(s), $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
let all = null, now = null, job = null, stamp = Date.now();

async function call(path, method = 'GET', body) {
  const raw = body instanceof Blob || typeof body === 'string';
  const r = await fetch(`/api/${path}`, { method, headers:{ 'x-fabrica':'1' }, body:body === undefined ? undefined : raw ? body : JSON.stringify(body) }).catch(() => { throw new Error('La fábrica está cerrada. Vuelve a abrirla con «node fabrica».'); });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `Error ${r.status}`);
  return out;
}
function toast(text, bad = false) { $('#toasts .toast:not(.bad)')?.remove(); const el = document.createElement('div'); el.className = `toast${bad ? ' bad' : ''}`; el.textContent = text; $('#toasts').append(el); setTimeout(() => el.remove(), bad ? 7000 : 3000); }
const levelPath = () => `${now.nivel}/${encodeURIComponent(now.id || '-')}`.replace(/\/-$/, '/');
const imageUrl = (kind, id, key, extra = '') => `/imagen/${kind}/${id || '-'}/${key}?v=${stamp}${extra}`;
const field = key => all.campos.find(f => f.clave === key);

// ── Lista de la izquierda ──
function renderRail() {
  const here = (kind, id) => (now && now.nivel === kind && now.id === id ? 'aria-current="true"' : '');
  const branch = (parent, depth) => all.tipos.filter(t => t.hereda === parent).map(t => `<button class="item sub" style="--depth:${depth}" data-open="tipo/${esc(t.id)}" ${here('tipo', t.id)}><span><b>${esc(t.titulo)}</b></span>${t.fallos ? `<i class="bad" title="Tiene fallos">${t.fallos}</i>` : ''}</button>${branch(t.id, depth + 1)}`).join('');
  $('#rail').innerHTML = `<h1>Fábrica Kouzina</h1>
    <h2>Clientes <button data-new="cliente">Nuevo cliente</button></h2>
    ${all.clientes.map(c => `<button class="item" data-open="cliente/${esc(c.id)}" ${here('cliente', c.id)}><img src="${imageUrl('cliente', c.id, 'marca.icono')}" alt=""><span><b>${esc(c.titulo)}</b><small>${esc(c.tipo || 'Base común')}</small></span>${c.fallos ? `<i class="bad" title="Tiene fallos">${c.fallos}</i>` : ''}</button>`).join('') || '<p class="item">Todavía no hay ninguno.</p>'}
    <h2>Tipos de negocio <button data-new="tipo">Nuevo tipo</button></h2>
    <button class="item sub" data-open="base/" ${here('base', '')}><span><b>Base común</b><small>Lo que comparten todos</small></span></button>
    ${branch('base', 1)}`;
}

async function openLevel(ref) {
  const [kind, id = ''] = ref.split('/');
  now = await call(`nivel/${kind}/${encodeURIComponent(id)}`);
  history.replaceState(null, '', `#${ref}`);
  render(); window.scrollTo(0, 0);
}
async function refresh() { all = await call('estado'); renderRail(); }
function render() { renderRail(); renderMain(); }

// ── Nivel abierto ──
function renderMain() {
  const client = now.nivel === 'cliente', base = now.nivel === 'base';
  const users = now.usan.map(id => all.clientes.find(c => c.id === id)?.titulo || id);
  $('#main').innerHTML = `
    <header class="head">${client ? `<img src="${imageUrl('cliente', now.id, 'marca.icono')}" alt="">` : ''}
      <div><h1>${esc(now.titulo)}</h1><div class="trail">${now.niveles.map((l, i) => (i === now.niveles.length - 1 ? `<span>${esc(l.titulo)}</span>` : `<button data-open="${esc(l.ref.replace(':', '/'))}${l.ref === 'base' ? '/' : ''}">${esc(l.titulo)}</button><span aria-hidden="true">›</span>`)).join('')}</div></div>
      ${client ? '<div class="actions"><button class="btn" data-do="try">Probar aquí</button></div>' : ''}
    </header>
    ${now.errores.length ? `<div class="alert"><b>Hay que arreglar esto antes de sacar el ejecutable:</b><ul>${now.errores.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
    ${now.avisos.length || (client && all.choques.length) ? `<div class="alert soft"><ul>${[...now.avisos, ...(client ? all.choques : [])].map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
    ${client ? machinesCard() + lookCard() : `<section class="card"><h2>${base ? 'Un cambio aquí llega a todos los clientes' : 'Un cambio aquí llega a sus clientes'}</h2><p class="help">${users.length ? `Lo usan: ${esc(users.join(', '))}. ` : 'Todavía no lo usa ningún cliente. '}Cada cliente lo recibe la próxima vez que saques su ejecutable, salvo en lo que tenga puesto como propio.</p>
      ${base ? '' : metaFields()}</section>`}
    ${all.grupos.map(groupCard).join('')}
    ${modulesCard()}
    ${client ? `<section class="card"><h2>De dónde hereda</h2><div class="fields">${parentField()}</div></section>` : ''}`;
}

function machinesCard() {
  const wanted = m => now.maquinas.includes(m.id), list = [...all.maquinas].sort((a, b) => wanted(b) - wanted(a));
  const busy = running();
  return `<section class="card" id="machines"><h2>Sacar el ejecutable</h2><p class="help">Un archivo por máquina, con todo dentro. Se descarga en .zip con sus instrucciones de instalación.</p>
    <div class="machines">${list.map(m => { const file = now.archivos[m.id], mine = busy && job.cliente === now.id && job.maquinas.includes(m.id); return `<div class="machine"><div><b>${esc(m.nombre)}</b><small>${esc(m.detalle)}</small></div><div class="foot">${file && !mine ? `<a class="btn" href="/descargas/${file.archivo.split(/[\\/]/).map(encodeURIComponent).join('/')}">Descargar (${Math.round(file.bytes / 1048576)} MB)</a><small>Compilación ${esc(file.compilacion)}, ${ago(file.fecha)}</small>` : ''}<button class="${file && !mine ? 'link' : 'btn main-btn'}" data-build="${m.id}" ${busy || now.errores.length ? 'disabled' : ''}>${mine ? 'Construyendo…' : file ? 'Volver a sacarlo' : 'Sacar ejecutable'}</button></div></div>`; }).join('')}</div>
    <p style="margin-top:14px"><button class="btn" data-build="${now.maquinas.join(',')}" ${busy || now.errores.length ? 'disabled' : ''}>Sacar los ${now.maquinas.length} de este cliente</button></p>
    ${job?.cliente === now.id ? `<div class="log" id="log">${esc(job.lineas.join('\n') || 'Empezando…')}</div>` : ''}</section>`;
}
const ago = date => { const m = Math.round((Date.now() - new Date(date)) / 60000); return m < 1 ? 'ahora mismo' : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `el ${new Date(date).toLocaleDateString('es-ES')}`; };

function lookCard() {
  const v = now.valor, name = v.nombre || '', color = palette(/^#[0-9a-f]{6}$/i.test(v['marca.color'] || '') ? v['marca.color'] : '#21664f'), icon = imageUrl('cliente', now.id, 'marca.icono');
  const legal = [v['fiscal.razonSocial'], v['fiscal.direccion'], v['fiscal.nif'] && `NIF: ${v['fiscal.nif']}`].filter(Boolean);
  return `<section class="card"><h2>Así sale</h2><p class="help">La ventana del servidor, la app y el tique.</p><div class="look"><div>
      <div class="window"><div class="bar"><img src="${icon}" alt="">${esc(name)} - servidor del local (no cerrar)</div><pre>${esc(name)} · Kouzina Local
  local "${esc(v.local || now.id)}"
  En este ordenador:  http://127.0.0.1:9101</pre></div>
      <div class="appbar"><img src="${icon}" alt=""><span><b>${esc(name.toUpperCase())}</b><small>${esc((v['marca.producto'] || '').toUpperCase())}</small></span><span class="pill" style="background:${color.brand}">Nueva mesa</span></div>
    </div>
    <div class="ticket">${v['marca.logoTique'] ? `<img src="${imageUrl('cliente', now.id, 'marca.logoTique', '&tique')}" alt="Logo del tique">` : ''}<span class="big">${esc(v['fiscal.nombreComercial'] || name)}</span>
${legal.length ? esc(legal.join('\n')) : '<span style="color:#b42318">Faltan la razón social, el NIF y la dirección</span>'}<hr>2 Café con leche      3,00<hr><b>TOTAL 3,00 €</b><hr>${esc(v['tique.pieCobro'] || '')}</div></div></section>`;
}

// ── Campos ──
const isOwn = origin => now.propios.includes(origin);
function originCell(key, origin, set) {
  if (isOwn(origin)) return `<div class="origin"><span class="chip own">${now.nivel === 'cliente' ? 'Propio' : 'Puesto aquí'}</span>${now.nivel === 'base' || field(key)?.propio ? '' : `<button class="link" data-inherit="${esc(key)}">Volver a heredar</button>`}</div>`;
  return `<div class="origin">${set ? `<span class="chip">${esc(now.titulos[origin] || origin)}</span>` : '<span class="chip none">Sin poner</span>'}</div>`;
}
function groupCard(group) {
  const fields = all.campos.filter(f => f.grupo === group.id && !(f.propio && now.nivel !== 'cliente') && !(f.soloFabrica && now.nivel !== 'base') && !(f.privado && now.nivel === 'tipo'));
  if (!fields.length) return '';
  return `<section class="card"><h2>${esc(group.nombre)}</h2><p class="help">${esc(group.ayuda)}</p><div class="fields">${fields.map(fieldRow).join('')}</div></section>`;
}
function fieldRow(f) {
  const v = now.valor[f.clave], origin = now.origen[f.clave], own = isOwn(origin), hint = [f.ayuda, f.privado && 'No se sube al repositorio.'].filter(Boolean).join(' ');
  return `<div class="field ${v !== undefined && !own ? 'inherited' : ''}" data-key="${f.clave}"><label for="f-${f.clave}">${esc(f.nombre)}${hint ? `<span class="hint">${esc(hint)}</span>` : ''}</label><div>${control(f, v)}<div class="problem" hidden></div></div>${originCell(f.clave, origin, v !== undefined)}</div>`;
}
function control(f, v) {
  const id = `id="f-${f.clave}" data-field="${f.clave}"`, hint = now.porDefecto[f.clave] || f.ejemplo || '';
  if (f.tipo === 'color') return `<div class="row"><input type="color" ${id} value="${esc(v || '#21664f')}"><code>${esc(v || '')}</code></div>`;
  if (f.tipo === 'opcion') return `<select ${id}>${f.opciones.map(([value, label]) => `<option value="${esc(value)}" ${value === v ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  if (f.tipo === 'si-no') return `<input type="checkbox" class="switch" ${id} ${v ? 'checked' : ''}>`;
  if (f.tipo === 'numero') return `<input type="number" ${id} value="${esc(v ?? '')}">`;
  if (f.tipo === 'lineas') return `<textarea rows="3" ${id}>${esc(v ?? '')}</textarea>`;
  if (f.tipo === 'clave') return `<input type="password" autocomplete="new-password" ${id} placeholder="${v ? 'Guardada. Escribe otra para cambiarla' : ''}">`;
  if (f.tipo === 'maquinas') return `<div class="checks" ${id}>${all.maquinas.map(m => `<label><input type="checkbox" id="maq-${m.id}" value="${m.id}" ${(v || []).includes(m.id) ? 'checked' : ''}>${esc(m.nombre)}</label>`).join('')}</div>`;
  if (f.tipo === 'mesas') return `<div ${id}>${(v || []).map((z, i) => zoneRow(z, i)).join('')}<div class="row"><button class="link" data-do="zone-add">Añadir zona</button><small>${now.mesas} mesas en total</small></div></div>`;
  if (f.tipo === 'carta') { const items = now.carta.split('\n').filter(l => l && !/^[#+*!]/.test(l)).length; return `<div class="row" ${id}><span>${items} productos en ${(now.carta.match(/^#/gm) || []).length} categorías</span><button class="btn" data-do="menu">Ver y cambiar la carta</button></div>`; }
  if (f.tipo === 'imagen') return `<div class="row" ${id}>${v ? `<img class="thumb" src="${imageUrl(now.nivel, now.id, f.clave)}" alt="${esc(f.nombre)}">` : ''}<label class="btn" style="font-weight:600">${v ? 'Cambiar imagen' : 'Elegir imagen'}<input type="file" accept="image/*" data-image="${f.clave}" hidden></label>${f.clave === 'marca.icono' && now.nivel === 'cliente' ? '<button class="link" data-do="initials">Hacer uno con las iniciales</button>' : ''}</div>`;
  return `<input type="text" ${id} value="${esc(v ?? '')}" placeholder="${esc(hint)}">`;
}
const zoneRow = (z, i) => `<div class="zone" data-zone="${i}"><label><span>Zona</span><input type="text" id="z${i}-zona" data-z="zona" value="${esc(z.zona)}"></label>${Array.isArray(z.lista) ? `<label style="grid-column:span 2"><span>Nombres, separados por comas</span><input type="text" id="z${i}-lista" data-z="lista" value="${esc(z.lista.join(', '))}"></label>` : `<label><span>Empiezan por</span><input type="text" id="z${i}-prefijo" data-z="prefijo" value="${esc(z.prefijo ?? '')}"></label><label><span>Cuántas</span><input type="number" min="1" max="200" id="z${i}-cantidad" data-z="cantidad" value="${esc(z.cantidad)}"></label>`}<button class="link" data-do="zone-remove" data-index="${i}" aria-label="Quitar ${esc(z.zona)}">Quitar</button></div>`;
const readZones = () => $$('.zone').map(row => { const zone = {}, old = now.valor.mesas[Number(row.dataset.zone)] || {}; for (const input of $$('[data-z]', row)) zone[input.dataset.z] = input.dataset.z === 'cantidad' ? Number(input.value) : input.dataset.z === 'lista' ? input.value.split(',').map(s => s.trim()).filter(Boolean) : input.value.trim(); return old.desde ? { ...zone, desde:old.desde } : zone; });

const metaFields = () => `<div class="fields">
  <div class="field"><label for="m-titulo">Nombre del tipo</label><div><input type="text" id="m-titulo" data-meta="titulo" value="${esc(now.titulo)}"></div><span></span></div>
  <div class="field"><label for="m-desc">Descripción</label><div><input type="text" id="m-desc" data-meta="descripcion" value="${esc(now.descripcion)}"></div><span></span></div>${parentField()}</div>`;
function parentField() {
  const options = [['base', 'Base común'], ...all.tipos.filter(t => !(now.nivel === 'tipo' && t.id === now.id)).map(t => [t.id, t.titulo]), ...(now.nivel === 'cliente' ? all.clientes.filter(c => c.id !== now.id).map(c => [`cliente:${c.id}`, `Otro local de ${c.titulo}`]) : [])];
  return `<div class="field"><label for="m-hereda">Hereda de<span class="hint">Al cambiarlo se conserva lo propio y cambia lo heredado.</span></label><div><select id="m-hereda" data-meta="hereda">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === now.hereda ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><div class="problem" hidden></div></div><span></span></div>`;
}

function modulesCard() {
  return `<section class="card"><h2>Módulos</h2><p class="help">Lo que se apaga no aparece en la app.</p><div class="modules">${all.modulos.map(m => { const v = now.modulos[m.id], key = `modulos.${m.id}.activo`, own = isOwn(v.origen); return `<div class="module ${v.activo ? '' : 'off'}"><input type="checkbox" class="switch" id="mod-${m.id}" data-module="${key}" ${v.activo ? 'checked' : ''} ${m.fijo ? 'disabled' : ''}><div><label for="mod-${m.id}"><b>${esc(m.nombre)}</b></label><small>${esc(m.detalle)}</small><div class="meta">${m.fijo ? '<span class="chip none">Siempre</span>' : own ? `<span class="chip own">${now.nivel === 'cliente' ? 'Propio' : 'Puesto aquí'}</span><button class="link" data-inherit="${key}">${now.nivel === 'base' ? 'Quitar' : 'Volver a heredar'}</button>` : v.origen ? `<span class="chip">${esc(now.titulos[v.origen] || '')}</span>` : ''}</div></div>${m.opciones && v.activo ? `<div class="options">${m.opciones.map(o => `<label>${esc(o.nombre)}<input type="text" id="opt-${m.id}-${o.id}" data-option="modulos.${m.id}.opciones.${o.id}" value="${esc(v.opciones[o.id].valor)}" placeholder="${esc(o.ejemplo || '')}"></label>`).join('')}</div>` : ''}</div>`; }).join('')}</div></section>`;
}

// ── Guardar ──
// Todo pasa en orden, de uno en uno: un clic justo después de escribir encuentra lo escrito ya guardado.
let line = Promise.resolve();
const inOrder = task => { const done = line.then(task); line = done.catch(() => {}); return done; };
// Mientras se mantiene pulsado el ratón no se repinta: el botón desaparecería antes de soltarlo.
let release = null;
addEventListener('pointerdown', () => { release ||= new Promise(done => { const up = () => setTimeout(() => { release = null; done(); }); for (const type of ['pointerup', 'pointercancel']) addEventListener(type, up, { once:true }); }); }, true);
// Vuelve a pintar sin mover la página ni perder lo que se esté escribiendo.
async function repaint() {
  await release;
  const y = window.scrollY, was = document.activeElement, typed = was?.id && was.defaultValue !== undefined && was.value !== was.defaultValue ? was.value : null;
  renderMain(); window.scrollTo(0, y);
  const el = was?.id && document.getElementById(was.id);
  if (el) { el.focus({ preventScroll:true }); if (typed !== null && el.type !== 'password' && el.type !== 'color') el.value = typed; }
}
const save = (key, value, options) => inOrder(() => saveNow(key, value, options));
async function saveNow(key, value, { inherit = false } = {}) {
  const problem = $(`.field[data-key="${key}"] .problem`);
  try {
    now = await call(`nivel/${levelPath()}`, 'PUT', inherit ? { clave:key, heredar:true } : { clave:key, valor:value });
    await refresh(); await repaint();
    toast(inherit ? 'Vuelve a heredarse.' : 'Guardado.');
  } catch (error) { if (problem) { problem.textContent = error.message; problem.hidden = false; } else toast(error.message, true); }
}
function commitField(input) {
  const f = field(input.dataset.field), before = now.valor[f.clave];
  let value = f.tipo === 'si-no' ? input.checked : f.tipo === 'numero' ? Number(input.value) : f.tipo === 'opcion' ? f.opciones.find(([v]) => String(v) === input.value)[0] : input.value;
  if (typeof value === 'string' && f.tipo !== 'lineas') value = value.trim();
  if (f.clave.endsWith('.nif')) value = value.toUpperCase().replace(/[\s.-]/g, '');
  if (f.clave === 'fiscal.serie') value = value.toUpperCase().replace(/\s/g, '');
  if (value === '' && f.tipo !== 'lineas') { if (isOwn(now.origen[f.clave]) && f.tipo !== 'clave') save(f.clave, undefined, { inherit:true }); return; }
  if (value !== before) save(f.clave, value);
}

document.addEventListener('change', event => {
  const t = event.target, d = t.dataset;
  if (d.field && t.matches('input,select,textarea')) return commitField(t);
  if (d.module) return save(d.module, t.checked);
  if (d.option) return save(d.option, t.value.trim(), { inherit:!t.value.trim() });
  if (d.meta) return save(d.meta, t.value.trim());
  if (d.z) return save('mesas', readZones());
  if (d.image) return t.files[0] && inOrder(() => upload(d.image, t.files[0]));
  const machines = t.closest('[data-field="ejecutable.maquinas"]');
  if (machines) return save('ejecutable.maquinas', $$('input:checked', machines).map(i => i.value));
  return undefined;
});

document.addEventListener('click', async event => {
  const t = event.target.closest('button'); if (!t) return;
  const d = t.dataset;
  try {
    if (d.open !== undefined) await inOrder(() => openLevel(d.open));
    else if (d.new) newDialog(d.new);
    else if (d.inherit) await save(d.inherit, undefined, { inherit:true });
    else if (d.build) { await inOrder(() => {}); await startBuild(d.build.split(',')); }
    else if (d.do === 'zone-add') await inOrder(() => saveNow('mesas', [...readZones(), nextZone()]));
    else if (d.do === 'zone-remove') await inOrder(() => saveNow('mesas', readZones().filter((_, i) => i !== Number(d.index))));
    else if (d.do === 'menu') menuDialog();
    else if (d.do === 'initials') await inOrder(initials);
    else if (d.do === 'close') $('#dialog').close();
    else if (d.do === 'try') await tryIt(t);
  } catch (error) { toast(error.message, true); }
});
async function tryIt(button) {
  // La pestaña se abre ya, con el clic: después el navegador la bloquearía.
  const tab = window.open('', '_blank'), id = now.id;
  button.disabled = true; button.textContent = 'Preparando…';
  try { await inOrder(() => {}); const { url } = await call('probar', 'POST', { cliente:id }); if (tab) tab.location = url; else location.href = url; }
  catch (error) { tab?.close(); throw error; }
  finally { const b = $('[data-do="try"]'); if (b) { b.disabled = false; b.textContent = 'Probar aquí'; } }
}
function nextZone() { const used = readZones().map(z => z.prefijo), prefijo = [...'ABCDEFGHJKLNPQRSUVWXYZ'].find(l => !used.includes(l)) || 'Z'; return { zona:'Zona nueva', prefijo, cantidad:4 }; }

// ── Imágenes: cualquier formato que abra el navegador se convierte a PNG ──
const toPng = canvas => new Promise(done => canvas.toBlob(done, 'image/png'));
async function sendImage(key, blob) { now = await call(`imagen/${levelPath()}/${key}`, 'PUT', blob); stamp = Date.now(); await refresh(); await repaint(); toast('Imagen guardada.'); }
async function upload(key, file) {
  try {
    const img = await createImageBitmap(file).catch(() => { throw new Error('Esa imagen no se puede abrir. Prueba con un PNG o un JPG.'); });
    const scale = Math.min(1, 1024 / Math.max(img.width, img.height)), canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    await sendImage(key, await toPng(canvas));
  } catch (error) { toast(error.message, true); }
}
async function initials() {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d'), color = palette(now.valor['marca.color'] || '#21664f');
  const letters = now.valor.nombre.split(/\s+/).filter(w => !/^(de|del|la|el|los|las|y|bar|restaurante|cafeter[ií]a)$/i.test(w)).slice(0, 2).map(w => w[0]).join('').toUpperCase() || now.valor.nombre[0].toUpperCase();
  canvas.width = canvas.height = 512;
  ctx.fillStyle = color.dark; ctx.beginPath(); ctx.roundRect(0, 0, 512, 512, 116); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = `700 ${letters.length > 1 ? 236 : 300}px Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(letters, 256, 272);
  await sendImage('marca.icono', await toPng(canvas));
}

// ── Construir ──
const running = () => job && ['en cola', 'en marcha'].includes(job.estado);
async function startBuild(machines) {
  if ($('.problem:not([hidden])', $('#main'))) throw new Error('Hay un campo marcado en rojo que no se ha guardado. Corrígelo antes de sacar el ejecutable.');
  job = await call('construir', 'POST', { cliente:now.id, maquinas:machines });
  await follow();
}
async function follow() {
  await repaint();
  while (running()) {
    await new Promise(r => setTimeout(r, 700));
    job = await call(`trabajo/${job.id}`);
    const log = $('#log'); if (log && now.id === job.cliente) { log.textContent = job.lineas.join('\n') || 'Empezando…'; log.scrollTop = log.scrollHeight; }
  }
  await inOrder(async () => { if (now.nivel === 'cliente' && now.id === job.cliente) now = await call(`nivel/${levelPath()}`); await repaint(); });
  toast(job.estado === 'hecho' ? 'Listo para descargar.' : `No se pudo construir: ${job.error}`, job.estado !== 'hecho');
}

// ── Ventanas ──
function dialog(html, submit) {
  const el = $('#dialog'); el.innerHTML = `<form method="dialog">${html}<p class="problem" hidden></p><div class="foot"><button type="button" class="btn" data-do="close">Cancelar</button><button class="btn main-btn">${submit.label}</button></div></form>`;
  $('form', el).addEventListener('submit', async event => { event.preventDefault(); try { await submit.run(new FormData(event.target)); el.close(); } catch (error) { const p = $('.problem', el); p.textContent = error.message; p.hidden = false; } });
  el.showModal();
}
function newDialog(kind) {
  const client = kind === 'cliente';
  const options = [...(client ? [] : [['base', 'Base común']]), ...all.tipos.map(t => [t.id, client && t.descripcion ? `${t.titulo}: ${t.descripcion.toLowerCase().replace(/\.$/, '')}` : t.titulo]), ...(client ? all.clientes.map(c => [`cliente:${c.id}`, `Otro local de ${c.titulo}`]) : [])];
  dialog(`<h2>${client ? 'Nuevo cliente' : 'Nuevo tipo de negocio'}</h2><p>${client ? 'Empieza con la carta, las mesas y los módulos de su tipo. Después cambias lo que sea distinto.' : 'Empieza igual que el tipo del que hereda. Después cambias lo que sea distinto.'}</p>
    <label for="n-name">${client ? 'Nombre del restaurante' : 'Nombre del tipo'}</label><input id="n-name" name="nombre" required maxlength="40" autofocus placeholder="${client ? 'Los Portales' : 'Pizzería'}">
    <label for="n-parent">${client ? 'Tipo de negocio' : 'Hereda de'}</label><select id="n-parent" name="hereda">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === 'restaurante' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`,
  { label:client ? 'Crear cliente' : 'Crear tipo', run:async data => { const { id } = await call(`nivel/${kind}`, 'POST', Object.fromEntries(data)); await refresh(); await openLevel(`${kind}/${id}`); } });
}
function menuDialog() {
  dialog(`<h2>Carta de ${esc(now.titulo)}</h2><p>Una línea por producto: nombre | precio | descripción. «#» abre una categoría, «+» añade un extra al producto de arriba y «*» un plato del menú, con sus opciones separadas por «;». «!» dice sus alérgenos, separados por comas, o «! ninguno».</p><textarea name="carta" aria-label="Carta" spellcheck="false">${esc(now.carta)}</textarea>`,
    { label:'Guardar la carta', run:async data => { now = await call(`carta/${levelPath()}`, 'PUT', String(data.get('carta'))); await refresh(); await repaint(); toast('Carta guardada.'); } });
}

try {
  await refresh();
  const ref = decodeURIComponent(location.hash.slice(1));
  await openLevel(/^(base|tipo|cliente)\//.test(ref) ? ref : all.clientes[0] ? `cliente/${all.clientes[0].id}` : 'base/').catch(() => openLevel('base/'));
  if ((job = all.trabajo)) await follow();
} catch (error) { $('#main').innerHTML = `<div class="alert">${esc(error.message)}</div>`; }
