// Saca los ejecutables de un cliente: contenido + instalador + Node.js oficial, uno por
// máquina. Se puede construir para cualquier máquina desde cualquier otra.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { FACTORY_DIR } from './herencia.mjs';
import { MACHINES } from './maquinas.mjs';
import { contentFor, INSTALLER } from './contenido.mjs';
import { officialNode, sha256 } from './node.mjs';
import { readme } from './leeme.mjs';
import { zip } from './zip.mjs';

export const DIST = path.resolve(process.env.KOUZINA_DIST || path.join(FACTORY_DIR, '..', 'dist'));
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', RESOURCE = 'NODE_SEA_BLOB';

// Las dos herramientas que tocan binarios se instalan la primera vez.
function tools() {
  if (!['postject', 'resedit'].every(name => fs.existsSync(path.join(FACTORY_DIR, 'node_modules', name)))) execSync('npm ci --no-audit --no-fund', { cwd:FACTORY_DIR, stdio:['ignore', 'ignore', 'inherit'] });
}

// → [{ maquina, archivo, compilacion, version, sha256, bytes, suelto? }]
//   suelto: deja también el programa sin comprimir (para probarlo o llevarlo en un USB)
export async function build(factory, id, { machines, dist = DIST, suelto = false, log = console.log } = {}) {
  const content = await contentFor(factory, id), { about } = content;
  const wanted = machines?.length ? machines : content.machines;
  for (const m of wanted) if (!MACHINES[m]) throw new Error(`no existe la máquina «${m}» (hay: ${Object.keys(MACHINES).join(', ')})`);
  log(`${about.nombre} · Kouzina Local ${about.version} · compilación ${about.build}`);
  const { missing } = id ? factory.resolve('cliente', id) : {};
  if (missing) log(`Aviso: ${missing}`);
  const cache = path.join(dist, '.cache'), folder = path.join(dist, id || 'generico');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kouzina-fabrica-'));
  const done = [];
  try {
    let blob = null;
    for (const id_ of wanted) {
      const machine = MACHINES[id_], node = await officialNode(about.node, machine.node, cache, log);
      log(`${machine.nombre}: preparando…`);
      let entries, single = null;
      if (machine.formato === 'app') entries = macApp(content, machine, node);
      else {
        tools();
        blob ||= await seaBlob(content, work, cache, log);
        single = machine.sistema === 'win32' ? await windowsExe(content, node, blob) : await linuxBinary(content, node, blob, work);
        if (machine.sistema === 'win32') single = sign(factory, single, about, work, log);
        entries = [{ name:`${about.archivo}${machine.extension || ''}`, data:single, mode:0o755 }];
      }
      entries.push({ name:'LEEME.txt', data:readme(content, machine) });
      fs.mkdirSync(folder, { recursive:true });
      const file = path.join(folder, `${about.base}-${id_}.zip`), packed = zip(entries);
      fs.writeFileSync(file, packed);
      const result = { maquina:id_, archivo:file, compilacion:about.build, version:about.version, sha256:sha256(packed), bytes:packed.length };
      if (suelto && single) { result.suelto = path.join(folder, `${about.base}-${id_}${machine.extension || ''}`); fs.writeFileSync(result.suelto, single, { mode:0o755 }); }
      done.push(result);
      // Qué se sacó, cuándo y para quién: el local ve su compilación en la ventana del servidor.
      fs.appendFileSync(path.join(dist, 'registro.jsonl'), `${JSON.stringify({ fecha:new Date().toISOString(), cliente:id || 'generico', nombre:about.nombre, node:about.node, ...result, suelto:undefined, archivo:path.relative(dist, file) })}\n`);
      log(`${machine.nombre}: listo · ${path.relative(process.cwd(), file)} (${(packed.length / 1048576).toFixed(0)} MB)`);
    }
  } finally { fs.rmSync(work, { recursive:true, force:true }); }
  return done;
}

// Paquete que Node.js lee al arrancar. Vale para todos los sistemas, pero lo tiene que
// preparar un Node.js de la misma versión que el que va dentro.
async function seaBlob({ files, about }, work, cache, log) {
  const host = `${{ win32:'win' }[process.platform] || process.platform}-${process.arch}`;
  const tool = process.version === `v${about.node}` ? process.execPath : await officialNode(about.node, host, cache, log);
  const assets = {};
  for (const [name, data] of files) { const file = path.join(work, 'contenido', name); fs.mkdirSync(path.dirname(file), { recursive:true }); fs.writeFileSync(file, data); assets[name] = file; }
  const config = path.join(work, 'sea.json'), blob = path.join(work, 'sea.blob');
  fs.writeFileSync(config, JSON.stringify({ main:INSTALLER, output:blob, disableExperimentalSEAWarning:true, useCodeCache:false, useSnapshot:false, assets }));
  execFileSync(tool, ['--experimental-sea-config', config], { stdio:['ignore', 'ignore', 'inherit'], env:{ ...process.env, NODE_OPTIONS:'' } });
  return fs.readFileSync(blob);
}

// node.exe con el paquete, el icono y los datos de versión como recursos de Windows.
async function windowsExe({ about, art }, node, blob) {
  const { NtExecutable, NtExecutableResource, Resource, Data } = await import('resedit');
  const exe = NtExecutable.from(fs.readFileSync(node), { ignoreCert:true }), res = NtExecutableResource.from(exe);
  const lang = 1033, codepage = 1200;
  for (const group of Resource.IconGroupEntry.fromEntries(res.entries)) Resource.IconGroupEntry.replaceIconsForResource(res.entries, group.id, group.lang, Data.IconFile.from(art.ico).icons.map(i => i.data));
  const info = Resource.VersionInfo.fromEntries(res.entries)[0] || Resource.VersionInfo.createEmpty();
  const [major, minor, patch] = about.version.split('.').map(Number), shown = `${about.version} (${about.build})`;
  for (const l of info.getAllLanguagesForStringValues()) info.removeAllStringValues(l);
  info.setFileVersion(major, minor, patch, 0, lang); info.setProductVersion(major, minor, patch, 0, lang);
  info.setStringValues({ lang, codepage }, {
    FileDescription:about.nombre, ProductName:'Kouzina Local', CompanyName:about.fabricante || 'Kouzina', InternalName:'KouzinaLocal', OriginalFilename:`${about.archivo}.exe`,
    FileVersion:shown, ProductVersion:shown, LegalCopyright:'Incluye Node.js, de la OpenJS Foundation y sus colaboradores (licencia MIT)',
  });
  info.outputToResourceEntries(res.entries);
  res.entries.push({ type:10, id:RESOURCE, lang, codepage, bin:blob });
  res.outputResource(exe);
  return lightFuse(Buffer.from(exe.generate()));
}
// Marca que le dice a Node.js que lleva un paquete dentro.
function lightFuse(bin) {
  const at = bin.indexOf(`${FUSE}:0`);
  if (at < 0 || bin.indexOf(`${FUSE}:0`, at + 1) >= 0) throw new Error('este Node.js no se puede convertir en ejecutable');
  bin[at + FUSE.length + 1] = 0x31;
  return bin;
}

async function linuxBinary({ about }, node, blob, work) {
  const { inject } = await import('postject');
  const file = path.join(work, `${about.base}-linux`);
  fs.copyFileSync(node, file); fs.chmodSync(file, 0o755);
  await quiet(() => inject(file, RESOURCE, blob, { sentinelFuse:FUSE }));
  return fs.readFileSync(file);
}
// postject cuenta por consola avisos internos que no aportan nada.
async function quiet(task) {
  const { log, warn } = console;
  console.log = console.warn = () => {};
  try { return await task(); } finally { console.log = log; console.warn = warn; }
}

// Aplicación de Mac: el Node.js oficial se queda como viene (firmado por su fabricante)
// y el programa va al lado. Un lanzador de texto los coloca y arranca el instalador.
function macApp({ files, about, art }, machine, node) {
  const app = `Instalar ${about.archivo}.app/Contents`, arm = machine.node.endsWith('arm64');
  const xml = s => String(s).replace(/[&<>]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;' })[c]);
  const sh = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const keys = { CFBundleName:`Instalar ${about.nombre}`, CFBundleDisplayName:`Instalar ${about.nombre}`, CFBundleIdentifier:'tech.quailabs.kouzina-local.instalar', CFBundlePackageType:'APPL', CFBundleShortVersionString:about.version, CFBundleVersion:about.version, CFBundleExecutable:'instalar', CFBundleIconFile:'icono', LSMinimumSystemVersion:'11.0' };
  const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n${Object.entries(keys).map(([k, v]) => `  <key>${k}</key><string>${xml(v)}</string>\n`).join('')}  <key>LSUIElement</key><true/>\n  <key>LSArchitecturePriority</key><array><string>${arm ? 'arm64' : 'x86_64'}</string></array>\n</dict></plist>\n`;
  const launcher = `#!/bin/sh
# Coloca Node.js en su sitio definitivo y arranca el instalador (programa/instalador.cjs).
AQUI="$(cd "$(dirname "$0")/../Resources" && pwd)"
DESTINO="\${KOUZINA_INSTALL_DIR:-$HOME/Library/Application Support/KouzinaLocal}/bin"
NOMBRE=${sh(about.archivo)}
aviso() { echo "$1" >&2; /usr/bin/osascript -e 'on run a' -e 'display dialog (item 1 of a) with title (item 2 of a) buttons {"Cerrar"} default button 1 with icon stop' -e 'end run' "$1" "$NOMBRE" >/dev/null 2>&1; exit 1; }
${arm ? `[ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] || aviso "Este archivo es para Mac con chip Apple y este Mac lleva Intel. Usa el archivo ${about.base}-mac-intel."` : '# La versión para Intel también funciona en un Mac con chip Apple si tiene Rosetta.'}
# -X y xattr: sin la marca de «descargado de internet», porque ya se ha dado permiso a esta aplicación.
{ /bin/mkdir -p "$DESTINO" && /bin/cp -X "$AQUI/node" "$DESTINO/.nuevo" && /bin/chmod 755 "$DESTINO/.nuevo" && /usr/bin/xattr -c "$DESTINO/.nuevo" && /bin/mv -f "$DESTINO/.nuevo" "$DESTINO/$NOMBRE"; } || aviso "No se pudo copiar el programa en $DESTINO. Comprueba que queda espacio en el disco."
exec "$DESTINO/$NOMBRE" "$AQUI/programa/instalador.cjs" "$@"
`;
  return [
    { name:`${app}/Info.plist`, data:Buffer.from(plist) },
    { name:`${app}/MacOS/instalar`, data:Buffer.from(launcher), mode:0o755 },
    { name:`${app}/Resources/icono.icns`, data:art.icns },
    { name:`${app}/Resources/node`, data:fs.readFileSync(node), mode:0o755 },
    { name:`${app}/Resources/programa/instalador.cjs`, data:fs.readFileSync(INSTALLER) },
    { name:`${app}/Resources/programa/icono.icns`, data:art.icns },
    ...[...files].map(([name, data]) => ({ name:`${app}/Resources/programa/${name}`, data })),
  ];
}

// Firma opcional con el certificado de firma de código de la fábrica. Es una orden en
// fabrica/privado/comun.json, por ejemplo: signtool sign /n "Mi empresa" /fd SHA256 {archivo}
function sign(factory, exe, about, work, log) {
  const command = factory.resolve('base').value.firma?.windows;
  if (!command) return exe;
  const file = path.join(work, `${about.base}.exe`);
  fs.writeFileSync(file, exe);
  log('Windows: firmando…');
  execSync(String(command).replaceAll('{archivo}', `"${file}"`), { stdio:['ignore', 'ignore', 'inherit'] });
  return fs.readFileSync(file);
}
