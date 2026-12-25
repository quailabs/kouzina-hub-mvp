// Prueba de verdad de los ejecutables en esta máquina (la lanza .github/workflows/fabrica.yml
// en Windows, Mac y Linux):
//   1. instala el genérico y hace una venta, como un local que ya trabajaba con «el-rincon»
//   2. instala encima el del cliente y comprueba que sale con su nombre y conserva la venta
//   3. tira el servidor y comprueba que vuelve solo, abre desde el icono y desinstala
//
//   node fabrica/pruebas/instalacion.mjs <genérico.zip> <cliente.zip> --instalar-aqui
//
// En lugar del genérico admite un instalador de antes de la fábrica (KouzinaLocal.exe,
// instalar.sh o INSTALAR.command), para probar la actualización de los locales que lo tienen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const [first, clientZip, sure] = process.argv.slice(2), old = !/\.zip$/.test(first || '');
if (sure !== '--instalar-aqui') { console.error('Instala y desinstala Kouzina Local en este ordenador. Si es lo que quieres, añade --instalar-aqui'); process.exit(1); }
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin', BASE = 'http://127.0.0.1:9101';
// En Windows, un usuario con espacios, tildes y eñe (la versión antigua no los admitía); en
// Mac, el de verdad (lo exige launchd).
const user = WIN ? path.join(os.tmpdir(), old ? 'JUAN CARLOS PRUEBA' : 'JOSÉ NÚÑEZ PRUEBA') : os.homedir();
const env = { ...process.env, KOUZINA_NO_ABRIR:'1', ...(WIN ? { USERPROFILE:user, LOCALAPPDATA:path.join(user, 'AppData', 'Local'), APPDATA:path.join(user, 'AppData', 'Roaming') } : {}) };
if (WIN) for (const dir of [env.LOCALAPPDATA, env.APPDATA, path.join(user, 'Desktop')]) fs.mkdirSync(dir, { recursive:true });
const HOME = WIN ? path.join(env.LOCALAPPDATA, 'KouzinaLocal') : MAC ? path.join(user, 'Library', 'Application Support', 'KouzinaLocal') : path.join(user, '.local', 'share', 'kouzina-local');

// EPIPE: el programa terminó sin leer el Intro que se le manda; no es un fallo.
const run = (cmd, args = [], options = {}) => { const r = spawnSync(cmd, args, { env, encoding:'utf8', timeout:180000, ...options }); if (r.error && r.error.code !== 'EPIPE') throw r.error; return { code:r.status, text:`${r.stdout || ''}${r.stderr || ''}` }; };
const ps = script => run('powershell', ['-NoProfile', '-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`]).text.trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const info = () => fetch(`${BASE}/api/hub/info`, { signal:AbortSignal.timeout(2000) }).then(r => r.json(), () => null);
async function until(what, test, seconds = 60) { for (let i = 0; i < seconds; i++) { const v = await test(); if (v) return v; await sleep(1000); } throw new Error(`${what}: no pasó en ${seconds} s\n${log()}`); }
const log = () => { try { return fs.readFileSync(path.join(HOME, 'kouzina-local.log'), 'utf8').split('\n').slice(-15).join('\n'); } catch (_) { return '(sin registro)'; } };
const step = text => console.log(`\n── ${text}`);

function unpack(zip) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kz-')), 'Descargas de María');
  fs.mkdirSync(dir, { recursive:true });
  // En Windows, con el propio Explorador («Extraer todo»), que es lo que usará el local.
  const r = WIN ? run('powershell', ['-NoProfile', '-Command', `$sh = New-Object -ComObject Shell.Application; $sh.Namespace('${dir}').CopyHere($sh.Namespace('${path.resolve(zip)}').Items(), 0x614)`]) : MAC ? run('ditto', ['-xk', path.resolve(zip), dir]) : run('unzip', ['-q', path.resolve(zip), '-d', dir]);
  assert.equal(r.code, 0, r.text);
  console.log(path.basename(zip), '→', fs.readdirSync(dir), r.text.trim());
  assert.ok(fs.readFileSync(path.join(dir, 'LEEME.txt'), 'utf8').includes('INSTALAR'));
  return path.join(dir, fs.readdirSync(dir).find(f => f !== 'LEEME.txt'));
}
async function install(program) {
  const before = (await info())?.build, script = /\.(sh|command)$/.test(program);
  if (MAC && !script) {
    // Con la marca de «descargado de internet» en Node.js, como quedaría tras bajarlo.
    run('xattr', ['-w', 'com.apple.quarantine', '0083;00000000;Safari;', path.join(program, 'Contents', 'Resources', 'node')]);
    assert.equal(run('open', [program]).code, 0);
    await sleep(1500);
    await until('fin del instalador', () => run('pgrep', ['-f', 'Resources/programa/instalador.cjs']).code !== 0, 120);
  } else {
    const enter = { input:'\n' }, r = script ? run('bash', [program], enter) : run(program, [], enter);
    console.log(r.text);
    assert.equal(r.code, 0); assert.match(r.text, /instalado y funcionando|esta funcionando/);
  }
  const now = await until('arranque', async () => { const i = await info(); return i && i.build !== before && i; });
  console.log(now);
  return now;
}
const uninstall = program => (MAC ? run(path.join(program, 'Contents', 'MacOS', 'instalar'), ['--desinstalar']) : run(program, ['--desinstalar']));
const action = async (shop, body) => { const r = await fetch(`${BASE}/api/action?shop=${shop}`, { method:'POST', body:JSON.stringify(body) }), j = await r.json(); assert.ok(r.ok, JSON.stringify(j)); return j.state; };

step(`Un local que ya trabajaba con ${old ? 'una versión de antes de la fábrica' : 'el instalador genérico'}`);
const generic = old ? path.resolve(first) : unpack(first), client = unpack(clientZip);
assert.equal((await install(generic)).shop, 'el-rincon');
await action('el-rincon', { type:'fiscal.update', patch:{ tradeName:'Los Portales Restaurante' } });
let state = await action('el-rincon', { type:'table.item.add', tableId:'B1', item:{ itemId:'cafe', name:'Café con leche', qty:2, unitPrice:1.5, lineTotal:3, modifiers:[] } });
state = await action('el-rincon', { type:'table.account.close', tableId:'B1', orderIds:state.orders.filter(o => o.tableId === 'B1').map(o => o.id), method:'Efectivo' });
assert.equal(state.paid.length, 1);

step('Encima, el ejecutable del cliente');
const now = await install(client);
assert.deepEqual([now.shop, now.cliente, now.nombre], ['los-portales', 'los-portales', 'Los Portales']);
state = (await (await fetch(`${BASE}/api/state?shop=los-portales`)).json()).state;
assert.equal(state.paid.length, 1, 'conserva la venta'); assert.equal(state.settings.venueName, 'Los Portales');
assert.ok(!state.menu.some(c => c.items.some(i => i.id === 'desayuno-chico')), 'la carta de El Rincón ya no está'); assert.ok(!state.tables.some(t => t.id === 'B1'), 'ni sus mesas'); assert.deepEqual(state.inventory, []);
const page = await (await fetch(BASE)).text();
assert.match(page, /<title>Los Portales/); assert.match(page, /LOS PORTALES/);
assert.match(log(), /Los Portales · Kouzina Local .* local "los-portales"/);

step('Icono y datos del programa');
if (WIN) {
  const about = JSON.parse(ps(`(Get-Item -LiteralPath '${client}').VersionInfo | Select-Object FileDescription, ProductName, CompanyName, FileVersion | ConvertTo-Json`));
  console.log(about); assert.equal(about.FileDescription, 'Los Portales');
  const link = JSON.parse(ps(`$f = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Los Portales.lnk'; (New-Object -ComObject WScript.Shell).CreateShortcut($f) | Select-Object FullName, TargetPath, Arguments, IconLocation | ConvertTo-Json`));
  console.log(link); assert.ok(fs.existsSync(link.TargetPath), 'el acceso directo apunta al programa'); assert.ok(fs.existsSync(link.IconLocation.replace(/,0$/, '')));
  if (process.env.CAPTURAS) ps(`Add-Type -AssemblyName System.Drawing; [Drawing.Icon]::ExtractAssociatedIcon('${client}').ToBitmap().Save('${path.join(process.env.CAPTURAS, 'icono-exe.png')}')`);
  assert.match(ps("(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KouzinaLocal').DisplayName"), /Los Portales/);
  const alive = ps("(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'KouzinaLocal*' }).ExecutablePath").split(/\r?\n/);
  assert.equal(alive.length, 1, `solo queda el servidor nuevo: ${alive}`);
} else if (MAC) {
  assert.ok(fs.existsSync('/Applications/Los Portales.app/Contents/Resources/icono.icns')); assert.ok(!fs.existsSync('/Applications/Kouzina Local.app'), 'el icono anterior se quita');
  assert.equal(run('xattr', [path.join(HOME, 'bin', 'Los Portales')]).text.includes('quarantine'), false);
  assert.equal(run('codesign', ['--verify', path.join(HOME, 'bin', 'Los Portales')]).code, 0, 'Node.js conserva su firma');
} else assert.match(fs.readFileSync(path.join(user, '.local', 'share', 'applications', 'kouzina-local.desktop'), 'utf8'), /Name=Los Portales\n/);

step('Si el servidor se cae, vuelve solo');
process.kill(Number(fs.readFileSync(path.join(HOME, 'kouzina-local.pid'), 'utf8')), 'SIGKILL');
await until('parada', async () => !(await info()), 10);
// En un Linux sin servicios de usuario no hay quien lo relance: lo hace el icono.
if (WIN || MAC || run('systemctl', ['--user', 'show-environment']).code === 0) await until('vuelta', info, 45); else console.log('(sin systemd de usuario: se salta)');

step('El icono abre la app');
const open = WIN ? run(fs.readdirSync(HOME).filter(f => /^KouzinaLocal-.*\.exe$/.test(f)).map(f => path.join(HOME, f))[0], ['--abrir']) : MAC ? run('open', ['-W', '/Applications/Los Portales.app']) : run(path.join(HOME, fs.readdirSync(HOME).find(f => /^KouzinaLocal-/.test(f))), ['--abrir']);
assert.equal(open.code, 0, open.text);

step('Desinstalar');
const bye = uninstall(client);
console.log(bye.text); assert.equal(bye.code, 0);
await until('parada', async () => !(await info()), 10); await sleep(12000);
assert.equal(await info(), null, 'no vuelve a arrancar');
assert.ok(fs.existsSync(path.join(WIN ? os.homedir() : user, '.kouzina-local', 'los-portales', 'state.json')) || fs.existsSync(path.join(user, '.kouzina-local', 'los-portales', 'state.json')), 'los datos se conservan');
console.log('\nInstalación, actualización y desinstalación: OK');
process.exit(0);
