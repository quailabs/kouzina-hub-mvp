// Kouzina Local para Windows en un solo .exe (Node.js Single Executable
// Application). Lleva dentro Node, el servidor del local, la app y la lógica
// del TPV: no hace falta instalar nada más.
//
//   Doble clic en KouzinaLocal.exe  → instala (o actualiza) y arranca.
//   KouzinaLocal.exe --servidor     → solo arranca el servidor (lo usa el inicio de Windows).
//   KouzinaLocal.exe --desinstalar  → quita el arranque automático (los datos se conservan).
'use strict';
const sea = require('node:sea');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { createRequire } = require('node:module');

const manifest = JSON.parse(sea.getAsset('manifest.json', 'utf8'));
const isWin = process.platform === 'win32';
const HOME = process.env.KOUZINA_INSTALL_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'KouzinaLocal');
const CODE = path.join(HOME, `v${manifest.version}-${manifest.hash.slice(0, 8)}`);
// Cada compilación se instala con su propio nombre: actualizar nunca tiene que
// sobrescribir un .exe que Windows tenga bloqueado.
const BUILD = manifest.hash.slice(0, 8);
const EXE = path.join(HOME, `KouzinaLocal-${BUILD}.exe`);
const PID = path.join(HOME, 'kouzina-local.pid');
const STARTUP = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const STARTUP_CMD = path.join(STARTUP, 'Kouzina Local.cmd');
const RUNNER = path.join(HOME, 'arrancar-servidor.cmd');
const LOG = path.join(HOME, 'kouzina-local.log');
// Mientras existe, el bucle de arranque no vuelve a lanzar el servidor (lo usa el instalador).
const STOP = path.join(HOME, 'detener');
const args = process.argv.slice(2);
// Dentro de un .exe, require() solo carga módulos de Node: el código extraído se
// carga con un require creado para su carpeta.
const loadLocal = () => createRequire(path.join(CODE, 'index.cjs'))(path.join(CODE, 'kouzina-local.mjs'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const run = (cmd, cmdArgs) => cp.spawnSync(cmd, cmdArgs, { stdio: 'ignore', windowsHide: true });

// Saca el programa (app, servidor y lógica del TPV) a una carpeta por versión.
function extract() {
  if (fs.existsSync(path.join(CODE, '.ok'))) return;
  for (const file of manifest.files) {
    const dest = path.join(CODE, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(sea.getRawAsset(file)));
  }
  fs.writeFileSync(path.join(CODE, 'src', 'package.json'), '{ "type": "module" }\n');
  fs.writeFileSync(path.join(CODE, '.ok'), manifest.hash);
}

// Para la copia que esté en marcha (este .exe o el instalador antiguo con Node).
async function stopRunning() {
  // Primero se avisa al bucle de arranque para que no relance el servidor que vamos a parar.
  try { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(STOP, ''); } catch (_) {}
  try { const pid = Number(fs.readFileSync(PID, 'utf8')); if (pid && pid !== process.pid) process.kill(pid); } catch (_) {}
  if (isWin) {
    // Nunca a sí mismo: si se abre desde un acceso directo llamado «Kouzina Local»,
    // la ventana de este instalador también se titula así.
    const notMe = ['/FI', `PID ne ${process.pid}`];
    run('taskkill', ['/FI', 'WINDOWTITLE eq Kouzina Local*', ...notMe, '/T', '/F']);
    run('taskkill', ['/FI', 'WINDOWTITLE eq Kouzina Print Bridge*', ...notMe, '/T', '/F']);
    // El servidor en segundo plano no siempre tiene ventana con ese título: se para
    // también por nombre de programa (todas las copias de KouzinaLocal.exe menos esta).
    // Los bucles de arranque de versiones anteriores (no conocen «detener») y todas
    // las copias de KouzinaLocal*.exe, se llamen como se llamen, menos esta.
    run('powershell', ['-NoProfile', '-Command', killScript()]);
  }
  await sleep(1500);
  // Si sigue respondiendo, el servidor antiguo corre como administrador: se pide permiso.
  if (isWin && await serverUp()) {
    console.log('  Windows pedirá permiso para cerrar la versión anterior de Kouzina Local. Acepta.');
    run('powershell', ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','${Buffer.from(killScript(), 'utf16le').toString('base64')}'`]);
    await sleep(1500);
  }
}

function killScript() {
  return `$me = ${process.pid}; Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $me -and (`
    + `($_.Name -like 'KouzinaLocal*.exe') -or `
    + `($_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*arrancar-servidor*') -or `
    + `($_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*KouzinaLocal*--servidor*') -or `
    + `($_.Name -eq 'node.exe' -and $_.CommandLine -like '*kouzina-*.mjs*')) } | `
    + `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
}

const serverUp = () => fetch('http://127.0.0.1:9101/api/hub/info', { signal: AbortSignal.timeout(1500) }).then(r => r.ok, () => false);

// Borra los .exe de versiones anteriores (si alguno sigue bloqueado, se queda para la próxima).
function cleanOldExes() {
  for (const name of fs.readdirSync(HOME)) {
    if (/^KouzinaLocal.*\.exe$/i.test(name) && name.toLowerCase() !== path.basename(EXE).toLowerCase()) { try { fs.unlinkSync(path.join(HOME, name)); } catch (_) {} }
  }
}

// Todo lo que escribe el servidor queda también en kouzina-local.log (la ventana
// minimizada se cierra si el servidor cae y el motivo se perdería).
function logToFile() {
  try { if (fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, LOG + '.1'); } catch (_) {}
  const write = (prefix, args) => { try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${prefix}${args.map(a => a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a)).join(' ')}\n`); } catch (_) {} };
  const log = console.log.bind(console), err = console.error.bind(console);
  console.log = (...a) => { write('', a); log(...a); };
  console.error = (...a) => { write('ERROR ', a); err(...a); };
  process.on('uncaughtException', error => { console.error('Kouzina Local se detuvo:', error); process.exit(1); });
}

async function serve() {
  extract();
  fs.mkdirSync(HOME, { recursive: true });
  logToFile();
  fs.writeFileSync(PID, String(process.pid));
  process.title = 'Kouzina Local';
  process.env.KOUZINA_BUILD = BUILD;
  const local = loadLocal();
  try {
    await local.main(process.argv);
  } catch (error) {
    if (error.code === 'EADDRINUSE') { console.log('Kouzina Local ya está en marcha en este ordenador.'); process.exit(0); }
    console.error('Kouzina Local no pudo arrancar:', error.message);
    process.exit(1);
  }
}

function firewall() {
  if (run('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=Kouzina Local']).status === 0) return;
  console.log('  Windows pedirá permiso para abrir el puerto 9101 a las tablets del local. Acepta.');
  run('powershell', ['-NoProfile', '-Command',
    "Start-Process netsh -Verb RunAs -Wait -ArgumentList 'advfirewall firewall add rule name=\"Kouzina Local\" dir=in action=allow protocol=TCP localport=9101 profile=private,domain'"]);
}

// Windows tarda un poco en soltar el .exe de la copia que acabamos de parar.
async function copyExe() {
  for (let i = 0; ; i++) {
    try { fs.copyFileSync(process.execPath, EXE); return; }
    catch (error) {
      if (i === 5 && isWin) run('powershell', ['-NoProfile', '-Command', killScript()]);
      if (i >= 19 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
        throw new Error(`No se pudo actualizar ${EXE} porque está en uso. Cierra todas las ventanas de Kouzina Local (o reinicia el ordenador) y vuelve a abrir este archivo.`);
      }
      await sleep(1000);
    }
  }
}

// Si algo falla, la ventana se queda abierta para que se pueda leer el motivo.
function fail(error) {
  // Sin esto, el arranque automático no volvería a lanzar la versión que ya había.
  if (!args.includes('--servidor')) { try { fs.unlinkSync(STOP); } catch (_) {} }
  console.error(`\n Kouzina Local no pudo instalarse: ${error.message || error}\n`);
  if (!isWin || args.includes('--servidor')) process.exit(1);
  console.error(' Pulsa Enter para cerrar esta ventana.');
  process.stdin.resume(); process.stdin.once('data', () => process.exit(1));
}

async function install() {
  console.log('\n ==============================================');
  console.log(`   Kouzina Local ${manifest.version} (compilación ${BUILD}) - servidor del local`);
  console.log('   (TPV sin internet + impresoras + cajón)');
  console.log(' ==============================================\n');
  await stopRunning();
  fs.mkdirSync(HOME, { recursive: true });
  if (path.resolve(process.execPath).toLowerCase() !== EXE.toLowerCase()) await copyExe();
  extract();
  // Arranque automático al iniciar sesión, minimizado. Sustituye al instalador antiguo.
  fs.mkdirSync(STARTUP, { recursive: true });
  for (const old of ['Kouzina Print Bridge.cmd']) { try { fs.unlinkSync(path.join(STARTUP, old)); } catch (_) {} }
  // Si el servidor se cae, se vuelve a arrancar a los 5 segundos.
  // Mientras el instalador está parando la copia antigua (archivo «detener»), no relanza.
  // Si el servidor se cae, se relanza: a los 10 s las dos primeras veces, luego cada
  // 2 minutos, y tras 8 caídas seguidas se para (el motivo queda en kouzina-local.log).
  fs.writeFileSync(RUNNER, [
    '@echo off', 'title Kouzina Local', 'set n=0', ':loop',
    `if exist "${STOP}" exit /b 0`,
    `if not exist "${EXE}" exit /b 0`,
    `"${EXE}" --servidor`,
    'set rc=%errorlevel%',
    'if "%rc%"=="0" exit /b 0',
    'set /a n+=1',
    `echo %date% %time% El servidor se detuvo con codigo %rc%, caida %n% de 8>> "${LOG}"`,
    `if %n% geq 8 echo %date% %time% Demasiadas caidas seguidas: no se relanza hasta reiniciar el ordenador.>> "${LOG}"`,
    'if %n% geq 8 exit /b 1',
    'if %n% geq 3 (timeout /t 120 /nobreak >nul) else (timeout /t 10 /nobreak >nul)',
    'goto loop', ''].join('\r\n'));
  fs.writeFileSync(STARTUP_CMD, `@echo off\r\nstart "Kouzina Local" /min cmd /d /c "${RUNNER}"\r\n`);
  firewall();
  try { fs.unlinkSync(STOP); } catch (_) {}
  // /s: cmd quita solo las comillas de fuera, así las rutas con espacios
  // (p. ej. C:\\Users\\JUAN CARLOS\\...) llegan enteras.
  cp.spawn('cmd', ['/d', '/s', '/c', `"start "Kouzina Local" /min cmd /d /c "${RUNNER}""`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).on('error', () => {}).unref();
  let up = false;
  for (let i = 0; i < 15 && !up; i++) {
    await sleep(1000);
    up = await fetch('http://127.0.0.1:9101/api/hub/info').then(r => r.ok ? r.json() : null, () => null).then(info => info?.build === BUILD);
  }
  if (up) cleanOldExes();
  console.log(up
    ? ' Kouzina Local está instalado y funcionando. Arranca solo al encender el ordenador.\n'
    : ` Kouzina Local está instalado, pero aún no responde. Reinicia el ordenador y vuelve a abrir\n http://127.0.0.1:9101. Si sigue sin abrir, mira el registro:\n   ${LOG}\n`);
  console.log(' 1) EN ESTE ORDENADOR abre:  http://127.0.0.1:9101');
  console.log('    Owner > Configuración > Hardware e impresoras: asigna las impresoras.\n');
  console.log(' 2) TABLETS Y MÓVILES DEL EQUIPO (mismo wifi) abren:');
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal).map(i => i.address);
  for (const ip of ips) console.log(`    http://${ip}:9101`);
  console.log('\n Los datos del local (pedidos y registro de facturas) se guardan en');
  console.log(`   ${path.join(os.homedir(), '.kouzina-local')}`);
  console.log('   No los borres: la normativa obliga a conservar el registro de facturación.\n');
  run('cmd', ['/c', 'start', '', 'http://127.0.0.1:9101']);
  console.log(' Pulsa Enter para cerrar esta ventana (Kouzina Local sigue funcionando).');
  process.stdin.resume(); process.stdin.once('data', () => process.exit(0));
}

async function uninstall() {
  await stopRunning();
  try { fs.unlinkSync(STARTUP_CMD); } catch (_) {}
  for (const name of fs.existsSync(HOME) ? fs.readdirSync(HOME) : []) if (name.startsWith('v')) fs.rmSync(path.join(HOME, name), { recursive: true, force: true });
  console.log('Kouzina Local desinstalado. Ya no arranca al encender el ordenador.');
  console.log(`Los datos del local se conservan en ${path.join(os.homedir(), '.kouzina-local')}`);
  console.log(`Puedes borrar la carpeta ${HOME} cuando quieras.`);
}

(async () => {
  if (args.includes('--desinstalar')) return uninstall();
  if (args.includes('--show-token') || args.includes('--show-urls')) { extract(); return loadLocal().main(process.argv); }
  if (args.includes('--servidor') || !isWin) return serve();
  return install();
})().catch(fail);
