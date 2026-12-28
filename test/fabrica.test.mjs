// Fábrica de ejecutables (fabrica/): herencia base → tipo → cliente, validación, carta
// en texto, identidad dentro del ejecutable, imágenes, zip y panel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { openFactory, merge, shortName, fileBase, FACTORY_DIR } from '../fabrica/lib/herencia.mjs';
import { parseMenu, menuToText } from '../fabrica/lib/carta.mjs';
import { openEditor, pretty } from '../fabrica/lib/editar.mjs';
import { contentFor } from '../fabrica/lib/contenido.mjs';
import { decodePng, encodePng, encodeIco, encodeIcns, ticketLogo, square, crc32 } from '../fabrica/lib/imagen.mjs';
import { zip } from '../fabrica/lib/zip.mjs';
import { palette } from '../fabrica/lib/paleta.mjs';
import { readme } from '../fabrica/lib/leeme.mjs';
import { MACHINES } from '../fabrica/lib/maquinas.mjs';
import { startPanel } from '../fabrica/lib/panel.mjs';
import { hubKeyFor, hubKeyValid } from '../src/hub-key.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kz-fabrica-'));
const dir = path.join(tmp, 'fabrica');
const put = (file, value) => { const f = path.join(dir, file); fs.mkdirSync(path.dirname(f), { recursive:true }); fs.writeFileSync(f, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)); };
const read = file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
const flat = (width, height, [r, g, b, a = 255]) => { const data = Buffer.alloc(width * height * 4); for (let i = 0; i < data.length; i += 4) data.set([r, g, b, a], i); return { width, height, data }; };

put('modulos.json', fs.readFileSync(path.join(FACTORY_DIR, 'modulos.json')));
put('marca/icono.png', encodePng(flat(256, 256, [33, 102, 79])));
put('base.json', { marca:{ producto:'Kouzina Hub', lema:'Pedido claro.', color:'#21664f', icono:'marca/icono.png' }, fiscal:{ serie:'T', iva:10, modalidad:'verifactu', entorno:'pruebas' }, tique:{ pieCobro:'Gracias' }, ejecutable:{ maquinas:['windows'], node:'22.24.0' }, fabricante:{ marca:'QuAI Labs' } });
put('tipos/restaurante.json', { titulo:'Restaurante', carta:'cartas/restaurante.txt', mesas:[{ zona:'Sala', prefijo:'M', cantidad:2 }] });
put('tipos/bar.json', { hereda:'restaurante', titulo:'Bar', mesas:[{ zona:'Barra', prefijo:'B', cantidad:3 }], modulos:{ marketing:false } });
put('cartas/restaurante.txt', '# ☕ Cafés\nCafé | 1,50\n+ Leche de avena | 0,40\n');
put('clientes/la-plaza/cliente.json', { hereda:'bar', nombre:'La Plaza', marca:{ color:'#9e1b1e' }, fiscal:{ iva:null } });
const factory = openFactory({ dir, privateDir:path.join(dir, 'privado') });

// 1) Cada nivel solo cambia lo suyo y se sabe de dónde sale cada valor
{
  const r = factory.resolve('cliente', 'la-plaza');
  assert.deepEqual(r.levels.map(l => l.ref), ['base', 'tipo:restaurante', 'tipo:bar', 'cliente:la-plaza']);
  assert.deepEqual([r.value.marca.color, r.value.marca.producto, r.value.fiscal.serie], ['#9e1b1e', 'Kouzina Hub', 'T']);
  assert.deepEqual(r.value.mesas, [{ zona:'Barra', prefijo:'B', cantidad:3 }], 'las listas se sustituyen enteras');
  assert.equal(r.value.fiscal.iva, undefined, 'null borra lo heredado');
  assert.deepEqual([r.origin['marca.color'], r.origin['marca.producto'], r.origin.mesas, r.origin.carta, r.origin.local, r.origin['fiscal.iva']], ['cliente:la-plaza', 'base', 'tipo:bar', 'tipo:restaurante', 'cliente:la-plaza', undefined]);
  assert.equal(r.value.local, 'la-plaza'); assert.equal(r.menu[0].items[0].name, 'Café'); assert.deepEqual(r.errors, []);
  assert.deepEqual(merge({ a:{ b:1, c:2 } }, { a:{ b:3 } }, 'x'), { a:{ b:3, c:2 } });

  // Un cambio en la base llega a todos, menos a quien tenga el suyo
  put('base.json', { ...read('base.json'), tique:{ pieCobro:'Hasta pronto' }, marca:{ ...read('base.json').marca, color:'#000000' } });
  const again = factory.resolve('cliente', 'la-plaza').value;
  assert.deepEqual([again.tique.pieCobro, again.marca.color], ['Hasta pronto', '#9e1b1e']);

  put('tipos/a.json', { hereda:'b' }); put('tipos/b.json', { hereda:'a' });
  assert.throws(() => factory.resolve('tipo', 'a'), /da vueltas/);
  fs.rmSync(path.join(dir, 'tipos/a.json')); fs.rmSync(path.join(dir, 'tipos/b.json'));
  assert.throws(() => factory.resolve('tipo', 'nada'), /no existe el tipo/);
}

// 2) Lo que está mal se dice antes de construir
{
  const problems = extra => { put('clientes/mal/cliente.json', { hereda:'bar', nombre:'Mal', ...extra }); const r = factory.resolve('cliente', 'mal'); return [...r.errors, ...r.warnings].join('\n'); };
  assert.equal(problems({}), '');
  assert.match(problems({ fiscal:{ nif:'B12345674' } }), /repositorio es público.*privado\/mal\.json/, 'los datos fiscales no van en archivos públicos');
  assert.match(problems({ nube:{ clave:'x' } }), /repositorio es público/); assert.match(problems({ nube:{ claveMaestra:'x' } }), /solo puede ir en/);
  assert.match(problems({ certificado:'x.pfx' }), /no puede ir en la fábrica/);
  assert.match(problems({ marca:{ colr:'#fff' } }), /no conozco «marca\.colr».*«marca\.color»/);
  assert.match(problems({ marca:{ color:'rojo' } }), /escribe un color/); assert.match(problems({ fiscal:{ iva:7 } }), /usa uno de estos/);
  assert.match(problems({ mesas:[{ zona:'Sala', prefijo:'M', cantidad:2 }, { zona:'Patio', prefijo:'M', cantidad:1 }] }), /«M1» está repetida/);
  assert.match(problems({ modulos:{ salon:false } }), /imprescindible/); assert.match(problems({ modulos:{ magia:true } }), /no existe el módulo/);
  assert.match(problems({ modulos:{ reservas:{ opciones:{ key:'sb_secret_abc' } } } }), /clave secreta/);
  assert.match(problems({ marca:{ icono:'no-esta.png' } }), /no encuentro la imagen/); assert.match(problems({ carta:'no-esta.txt' }), /no encuentro la carta/);
  await assert.rejects(factory.perfil('mal'), /tiene fallos/);
  // Sin los datos de la factura se puede construir, pero se avisa de cuáles faltan
  problems({}); assert.match(factory.resolve('cliente', 'mal').missing, /^faltan la razón social, el NIF y la dirección \(van en .*privado\/mal\.json\)/);
  put('privado/mal.json', { fiscal:{ razonSocial:'Mal SL', direccion:'Calle Mayor 1' } }); assert.match(factory.resolve('cliente', 'mal').missing, /^falta el NIF \(va en/);
  put('privado/mal.json', { fiscal:{ razonSocial:'Mal SL', direccion:'Calle Mayor 1', nif:'B12345674' } }); assert.equal(factory.resolve('cliente', 'mal').missing, ''); assert.equal(factory.resolve('tipo', 'bar').missing, '');
  for (const f of ['clientes/mal', 'privado/mal.json']) fs.rmSync(path.join(dir, f), { recursive:true });
}

// 3) Segundo local de un cliente: hereda la marca, no su identidad
{
  put('clientes/la-plaza-playa/cliente.json', { hereda:'cliente:la-plaza', nombre:'La Plaza Playa' });
  put('privado/la-plaza.json', { fiscal:{ nif:'B12345674', razonSocial:'La Plaza SL', direccion:'Calle Mayor 1' }, nube:{ clave:'clave-de-la-plaza' } });
  const r = factory.resolve('cliente', 'la-plaza-playa');
  assert.deepEqual([r.value.marca.color, r.value.local, r.value.fiscal.nif, r.value.nube?.clave], ['#9e1b1e', 'la-plaza-playa', 'B12345674', undefined]);
  assert.match(factory.conflicts().join(), /mismo NIF y la misma serie/, 'dos locales no pueden repetir números de factura');
  put('clientes/la-plaza-playa/cliente.json', { hereda:'cliente:la-plaza', nombre:'La Plaza Playa', fiscal:{ serie:'P' } });
  assert.deepEqual(factory.conflicts(), []);
}

// 4) La carta en texto va y vuelve sin perder nada
{
  const text = '# 🍽️ Comidas\nMenú del día | 13,50 | Bebida incluida\n* Primer plato: Sopa; Torreznos +1,50\n* Postre: Flan\n+ Pan | 0,00\nCroquetas | 9\n\n# Vinos y copas\nRioja | 2,5 €\n// comentario\n';
  const { menu, errors, total } = parseMenu(text);
  assert.deepEqual([errors, total, menu.map(c => c.icon)], [[], 3, ['🍽️', '🍷']]);
  const day = menu[0].items[0];
  assert.deepEqual([day.kind, day.price, day.courses.length, day.courses[0].options[1].supplement, day.modifiers[0].price], ['package', 13.5, 2, 1.5, 0]);
  assert.deepEqual(parseMenu(menuToText(menu)).menu, menu);
  assert.deepEqual(parseMenu('Suelto | 3\n# A\nSin precio\nMalo | gratis\n+ Extra').errors.map(e => e.split(':')[0]), ['línea 1', 'línea 3', 'línea 4', 'línea 5']);
  // «!» son los alérgenos: por su nombre, en singular o plural, y «ninguno» no es lo mismo que no decirlo
  const marked = parseMenu('# Dulces\nCrepa | 4\n! Lácteos, huevo y GLUTEN; frutos secos\n+ Nata | 0,50\nZumo | 2\n! ninguno\nFlan | 2\n');
  assert.deepEqual([marked.errors, marked.menu[0].items.map(i => i.allergens)], [[], [['gluten', 'eggs', 'milk', 'nuts'], [], undefined]]);
  assert.deepEqual(parseMenu(menuToText(marked.menu)).menu, marked.menu); assert.match(menuToText(marked.menu), /! gluten, huevo, lácteos, frutos secos\n\+ Nata/); assert.match(menuToText(marked.menu), /Zumo \| 2,00\n! ninguno\nFlan/);
  assert.deepEqual(parseMenu('# A\n! gluten\nB | 1\n! glten\n!').errors.map(e => e.replace(/ \(hay.*/, '')), ['línea 2: hay unos alérgenos («!») sin un producto encima', 'línea 4: no conozco el alérgeno «glten»', 'línea 5: escribe los alérgenos así: «! Gluten, lácteos», o «! ninguno»']);
  assert.deepEqual([shortName('Los Portales'), shortName('Restaurante El Mirador'), fileBase('Café & Té «Ñandú»')], ['Los Portales', 'Restaurante El', 'CafeTeNandu']);
}

// 5) Del panel al archivo que toca: lo público al repositorio y lo privado aparte
{
  const editor = openEditor(factory), id = editor.create('cliente', { nombre:'Bar Núñez', hereda:'bar' });
  assert.equal(id, 'bar-nunez');
  assert.throws(() => editor.create('cliente', { nombre:'Bar Nuñez', hereda:'bar' }), /Ya existe/); assert.throws(() => editor.create('cliente', { nombre:'Otro', hereda:'nada' }), /no existe el tipo/);
  editor.set('cliente', id, 'fiscal.nif', 'B12345674'); editor.set('cliente', id, 'fiscal.serie', 'N'); editor.set('cliente', id, 'modulos.ia.activo', false);
  assert.deepEqual(read('clientes/bar-nunez/cliente.json'), { hereda:'bar', nombre:'Bar Núñez', fiscal:{ serie:'N' }, modulos:{ ia:{ activo:false } } });
  assert.deepEqual(read('privado/bar-nunez.json'), { fiscal:{ nif:'B12345674' } });
  assert.throws(() => editor.set('cliente', id, 'fiscal.nif', 'B12345678'), /no cuadra/); assert.equal(read('privado/bar-nunez.json').fiscal.nif, 'B12345674');
  assert.throws(() => editor.set('tipo', 'bar', 'nombre', 'x'), /de cada cliente/); assert.throws(() => editor.set('cliente', id, 'nube.claveMaestra', 'x'), /ponlo en la base/);
  assert.throws(() => editor.set('tipo', 'restaurante', 'hereda', 'bar'), /da vueltas/); assert.equal(read('tipos/restaurante.json').hereda, undefined, 'un cambio que rompe la herencia no se guarda');
  editor.set('cliente', id, 'fiscal.serie', undefined); assert.equal(read('clientes/bar-nunez/cliente.json').fiscal, undefined); editor.set('cliente', id, 'fiscal.serie', 'N');
  assert.throws(() => editor.menu('cliente', id, '# A\nMal | x'), /no es un precio/); assert.equal(editor.menu('cliente', id, '# Tapas\nBravas | 5,50\n'), 1);
  editor.image('cliente', id, 'marca.icono', encodePng(flat(300, 200, [200, 0, 0]))); assert.equal(read('clientes/bar-nunez/cliente.json').marca.icono, 'marca/icono.png');
  const icon = decodePng(fs.readFileSync(path.join(dir, 'clientes/bar-nunez/marca/icono.png'))); assert.deepEqual([icon.width, icon.height, icon.data[3]], [300, 300, 0], 'el icono queda cuadrado, con el sobrante transparente');
  assert.equal(pretty({ a:[1, 2], b:{ c:'x' } }), '{\n  "a": [1, 2],\n  "b": { "c": "x" }\n}');
}

// 6) El ejecutable sale con el nombre del cliente y sin nada que no deba llevar
{
  put('privado/comun.json', { nube:{ url:'https://kh.example', claveMaestra:'maestra-secreta' }, firma:{ windows:'firmar {archivo}' }, fabricante:{ nif:'12345678Z', nombre:'Fabricante' } });
  put('clientes/bar-nunez/cliente.json', { ...read('clientes/bar-nunez/cliente.json'), nombre:'Bar «Ñ» & Hijos </title>', nombreCorto:'Bar Ñ' });
  const { files, about, perfil } = await contentFor(factory, 'bar-nunez'), text = name => files.get(name).toString('utf8');
  assert.deepEqual([perfil.nombre, perfil.local, perfil.fiscal.nif, perfil.fiscal.nombreComercial, perfil.modulos.marketing.activo, perfil.modulos.ia.activo, perfil.carta[0].items[0].name, perfil.mesas.length], ['Bar «Ñ» & Hijos </title>', 'bar-nunez', 'B12345674', 'Bar «Ñ» & Hijos </title>', false, false, 'Bravas', 3]);
  // Con carta propia lleva también la de muestra de su tipo, para quitarla donde siga puesta. Con la heredada, no.
  assert.equal(perfil.cartaMuestra[0].items[0].name, 'Café'); assert.equal((await contentFor(factory, 'la-plaza')).perfil.cartaMuestra, undefined);
  assert.match(text('app/index.html'), /<title>Bar «Ñ» &amp; Hijos &lt;\/title&gt; · Kouzina Hub<\/title>/); assert.match(text('app/index.html'), /BAR «Ñ» &amp; HIJOS/);
  const manifest = JSON.parse(text('app/manifest.webmanifest')); assert.deepEqual([manifest.short_name, manifest.start_url], ['Bar Ñ', '/?shop=bar-nunez']);
  const page = {}; new Function('window', text('app/perfil.js'))(page); assert.equal(page.KOUZINA_PERFIL.nombre, 'Bar «Ñ» & Hijos </title>'); assert.ok(!text('app/perfil.js').includes('</title>'));
  assert.ok(!/B12345674|kl1_|12345678Z/.test(text('app/perfil.js')), 'lo que se sirve a las tablets no lleva datos fiscales ni claves');
  // Su clave de la nube solo abre su local, y la maestra no viaja
  assert.equal(perfil.nube.clave, await hubKeyFor('maestra-secreta', 'bar-nunez'));
  assert.ok(await hubKeyValid(perfil.nube.clave, 'maestra-secreta', 'bar-nunez')); assert.ok(!await hubKeyValid(perfil.nube.clave, 'maestra-secreta', 'la-plaza')); assert.ok(await hubKeyValid('maestra-secreta', 'maestra-secreta', 'la-plaza'));
  for (const [name, data] of files) assert.ok(!data.includes('maestra-secreta') && !data.includes('firmar {archivo}') && !data.includes('La Plaza SL'), `${name} lleva algo que no debe`);
  assert.ok(![...files.keys()].some(f => f.startsWith('app/brand/')), 'no lleva las imágenes de otros clientes');
  assert.match(text('app/sw.js'), new RegExp(`kouzina-hub-static-[0-9a-f]{8}-`)); assert.deepEqual([about.archivo, about.build.length], ['Bar «Ñ» & Hijos </title>', 8]);
  assert.equal((await contentFor(factory, 'bar-nunez')).about.build, about.build, 'con lo mismo dentro, la misma compilación'); assert.notEqual((await contentFor(factory, 'la-plaza')).about.build, about.build);
  const generic = await contentFor(factory); assert.equal(generic.perfil, null); assert.ok(!generic.files.has('perfil.json')); assert.match(generic.files.get('app/index.html').toString(), /<title>Kouzina Hub<\/title>/);
  for (const machine of Object.values(MACHINES)) assert.match(readme({ about, perfil }, machine).toString(), /INSTALAR[\s\S]*ACTUALIZAR[\s\S]*QUITAR/);
}

// 7) Imágenes: icono de Windows y Mac, y logo del tique sin deformar
{
  const img = flat(37, 21, [10, 200, 30, 128]), back = decodePng(encodePng(img)); assert.deepEqual([back.width, back.height, back.data.equals(img.data)], [37, 21, true]);
  assert.throws(() => decodePng(Buffer.from('no es un png')), /PNG/);
  const icon = square(flat(512, 512, [158, 27, 30]), 512), ico = encodeIco(icon), icns = encodeIcns(icon);
  assert.deepEqual([ico.readUInt16LE(2), ico.readUInt16LE(4) >= 5], [1, true]); assert.equal(icns.toString('latin1', 0, 4), 'icns'); assert.equal(icns.readUInt32BE(4), icns.length);
  for (const [w, h, width, height] of [[600, 600, 320, 320], [900, 1620, 176, 317], [1000, 200, 384, 77], [100, 50, 96, 48]]) { const logo = ticketLogo(flat(w, h, [0, 0, 0])); assert.deepEqual([logo.width, logo.height], [width, height]); assert.equal(Buffer.from(logo.data, 'base64').length, width / 8 * height); }
  assert.ok(Buffer.from(ticketLogo(flat(80, 80, [255, 255, 255])).data, 'base64').every(b => b === 0), 'lo blanco no gasta tinta');
  const light = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)); return .2126 * r + .7152 * g + .0722 * b; };
  for (const color of ['#a3362a', '#ffe000', '#ffffff', '#000000', '#21664f']) assert.ok(1.05 / (light(palette(color).brand) + .05) >= 4.4, `${color}: el texto blanco se lee sobre el color`);
}

// 8) Zip con nombres con tildes y permisos de ejecución
{
  const packed = zip([{ name:'Peña.exe', data:Buffer.from('hola'.repeat(100)), mode:0o755 }, { name:'LEEME.txt', data:Buffer.from('x') }]);
  const end = packed.length - 22, central = packed.readUInt32LE(end + 16); assert.equal(packed.readUInt16LE(end + 10), 2);
  assert.equal(packed.readUInt32LE(central), 0x02014b50); assert.equal(packed.readUInt32LE(central + 38) >>> 16, 0o100755); assert.equal(packed.readUInt16LE(central + 8) & 0x0800, 0x0800);
  const nameLength = packed.readUInt16LE(26), size = packed.readUInt32LE(18); assert.equal(packed.toString('utf8', 30, 30 + nameLength), 'Peña.exe');
  const data = zlib.inflateRawSync(packed.subarray(30 + nameLength, 30 + nameLength + size)); assert.equal(data.toString(), 'hola'.repeat(100)); assert.equal(packed.readUInt32LE(14), crc32(data));
}

// 9) Panel: solo para este ordenador
{
  process.env.KOUZINA_NO_ABRIR = '1';
  const log = console.log; console.log = () => {};
  const { server, url } = await startPanel(factory, { port:9205 }); console.log = log;
  const call = (route, method = 'GET', body, headers = { 'x-fabrica':'1' }) => fetch(`${url}api/${route}`, { method, headers, body:body && JSON.stringify(body) }).then(async r => ({ status:r.status, body:await r.json() }));
  assert.equal((await call('estado', 'GET', undefined, {})).status, 403, 'otra web abierta en el navegador no puede usarla');
  const state = (await call('estado')).body; assert.deepEqual(state.clientes.map(c => c.id), ['bar-nunez', 'la-plaza', 'la-plaza-playa']); assert.ok(!JSON.stringify(state).includes('maestra-secreta'));
  const base = await call('nivel/base/'); assert.equal(base.body.valor['nube.claveMaestra'], true, 'las claves no se enseñan'); assert.ok(!JSON.stringify(base.body).includes('maestra-secreta'));
  const saved = await call('nivel/cliente/la-plaza', 'PUT', { clave:'marca.color', valor:'#123456' }); assert.deepEqual([saved.status, saved.body.valor['marca.color']], [200, '#123456']);
  assert.equal((await call('nivel/cliente/la-plaza', 'PUT', { clave:'marca.color', valor:'azul' })).status, 400); assert.equal(read('clientes/la-plaza/cliente.json').marca.color, '#123456');
  assert.equal((await call('nivel/cliente/la-plaza', 'PUT', { clave:'marca.color', heredar:true })).body.origen['marca.color'], 'base');
  for (const route of ['nivel/cliente/..%2F..%2Fetc', 'nivel/privado/comun', 'nivel/base/x']) assert.equal((await call(route)).status, 404, route);
  assert.equal((await fetch(`${url}descargas/..%2F..%2Fpackage.json`)).status, 404); assert.equal((await fetch(`${url}imagen/privado/comun/marca.icono`)).status, 404);
  assert.equal((await fetch(`${url}imagen/cliente/bar-nunez/marca.icono`)).headers.get('content-type'), 'image/png');
  assert.equal((await call('construir', 'POST', { cliente:'nadie', maquinas:['linux'] })).status, 400);
  server.closeAllConnections(); await new Promise(r => server.close(r));
}

// 10) Los clientes de verdad del repositorio están bien y sin datos privados
{
  const real = openFactory({ privateDir:path.join(tmp, 'sin-privado') });
  for (const id of real.clientIds()) { const r = real.resolve('cliente', id); assert.deepEqual([r.errors, r.warnings], [[], []], id); assert.ok(r.menu.length, `${id} tiene carta`); }
  for (const id of real.typeIds()) assert.deepEqual(real.resolve('tipo', id).errors, [], id);
  assert.deepEqual(real.conflicts(), []);
  const { perfil, files } = await contentFor(real, 'los-portales');
  assert.deepEqual([perfil.nombre, perfil.local, perfil.fiscal.nombreComercial, perfil.fiscal.nif], ['Los Portales', 'los-portales', 'Los Portales Restaurante', undefined]);
  assert.ok(files.has('app/brand/los-portales/emblema.png')); assert.ok(perfil.tique.logo.height <= 320);
}

fs.rmSync(tmp, { recursive:true, force:true });
console.log('Fábrica de ejecutables: OK');
process.exit(0);
