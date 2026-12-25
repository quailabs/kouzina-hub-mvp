// Instalador y arranque de Kouzina Local. Va dentro de todos los ejecutables que saca
// la fábrica (fabrica/), con el nombre del cliente si se hizo para uno:
//   Windows y Linux  un solo archivo con Node.js dentro (Single Executable Application)
//   Mac              una aplicación con el Node.js oficial al lado
//
//   doble clic       instala o actualiza, arranca el servidor y abre la app
//   --servidor       solo el servidor (lo usa el arranque automático)
//   --abrir          abre la app y, si está parado, arranca antes el servidor (lo usa el icono)
//   --desinstalar    quita el arranque automático y el icono; los datos se conservan
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { createRequire } = require('node:module');

const sea = (() => { try { const s = require('node:sea'); return s.isSea() ? s : null; } catch (_) { return null; } })();
const asset = name => (sea ? Buffer.from(sea.getRawAsset(name)) : fs.readFileSync(path.join(__dirname, name)));
const manifest = JSON.parse(asset('manifest.json').toString('utf8'));
const { build: BUILD, version: VERSION, nombre: NAME } = manifest;
const WIN = process.platform === 'win32', MAC = process.platform === 'darwin';
const USER = os.homedir();
const HOME = process.env.KOUZINA_INSTALL_DIR || (WIN ? path.join(process.env.LOCALAPPDATA || path.join(USER, 'AppData', 'Local'), 'KouzinaLocal')
  : MAC ? path.join(USER, 'Library', 'Application Support', 'KouzinaLocal')
    : path.join(process.env.XDG_DATA_HOME || path.join(USER, '.local', 'share'), 'kouzina-local'));
const CODE = path.join(HOME, `v${VERSION}-${BUILD}`);
// Cada compilación se instala con su propio nombre: actualizar nunca tiene que
// sobrescribir un programa que el sistema tenga bloqueado. En Mac el programa es
// Node.js, que ya ha colocado el lanzador de la aplicación.
const EXE = MAC ? process.execPath : path.join(HOME, `KouzinaLocal-${BUILD}${WIN ? '.exe' : ''}`);
const PID = path.join(HOME, 'kouzina-local.pid');
const LOG = path.join(HOME, 'kouzina-local.log');
const LINKS = path.join(HOME, 'accesos.json');
const DATA = path.join(USER, '.kouzina-local');
const PORT = Number(process.env.KOUZINA_BRIDGE_PORT) || 9101;
const URL_APP = `http://127.0.0.1:${PORT}/`;
const args = process.argv.slice(2);
// Dentro del ejecutable, require() solo carga módulos de Node: el código extraído
// se carga con un require creado para su carpeta.
const loadLocal = () => createRequire(path.join(CODE, 'index.cjs'))(path.join(CODE, 'kouzina-local.mjs'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const run = (cmd, cmdArgs, options = {}) => cp.spawnSync(cmd, cmdArgs, { stdio: 'ignore', windowsHide: true, ...options });
const output = (cmd, cmdArgs) => { try { return cp.execFileSync(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 15000 }).toString('utf8'); } catch (_) { return ''; } };
const detached = (cmd, cmdArgs, options = {}) => cp.spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore', ...options }).on('error', () => {}).unref();
const remove = target => { try { fs.rmSync(target, { recursive: true, force: true }); } catch (_) {} };
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, mode ? { mode } : undefined); };

// Saca el programa (app, servidor y lógica del TPV) a una carpeta por compilación.
function extract() {
  if (fs.existsSync(path.join(CODE, '.ok'))) return;
  for (const file of [...manifest.files, 'manifest.json']) write(path.join(CODE, file), asset(file));
  if (!sea) fs.copyFileSync(__filename, path.join(CODE, 'instalador.cjs'));
  fs.writeFileSync(path.join(CODE, '.ok'), BUILD);
}

const serverInfo = () => fetch(`${URL_APP}api/hub/info`, { signal: AbortSignal.timeout(1500) }).then(r => (r.ok ? r.json() : null), () => null);
async function waitFor(test, seconds) {
  for (let i = 0; i < seconds; i++) { const info = await serverInfo(); if (test(info)) return info || true; await sleep(1000); }
  return null;
}

// ── Lo propio de cada sistema ────────────────────────────────────────────────
//   stop()      para la copia que esté en marcha
//   autostart() deja el servidor en el arranque automático (y lo relanza si se cae)
//   start()     lo arranca ahora
//   icon()      crea el icono y devuelve las rutas creadas
//   browser()   abre la app
//   undo()      quita el arranque automático

const windows = (() => {
  const STARTUP = path.join(process.env.APPDATA || path.join(USER, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const STARTUP_CMD = path.join(STARTUP, 'Kouzina Local.cmd');
  const RUNNER = path.join(HOME, 'arrancar-servidor.cmd');
  // Mientras existe, el bucle de arranque no vuelve a lanzar el servidor (lo usa el instalador).
  const STOP = path.join(HOME, 'detener');
  const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KouzinaLocal';
  // PowerShell toma también las comillas tipográficas como comillas.
  const quote = s => `'${String(s).replace(/['‘’‚‛]/g, '$&$&')}'`;
  const encoded = script => Buffer.from(script, 'utf16le').toString('base64');
  const powershell = script => run('powershell', ['-NoProfile', '-EncodedCommand', encoded(script)]);
  // En los .cmd, «%» y los símbolos de consola del nombre no pueden romper la línea.
  const plain = s => String(s).replace(/[%^&|<>"!]/g, ' ');

  // Los bucles de arranque de versiones anteriores (no conocen «detener») y todas
  // las copias de KouzinaLocal*.exe, se llamen como se llamen, menos esta.
  const killScript = () => `$me = ${process.pid}; Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $me -and (`
    + `($_.Name -like 'KouzinaLocal*.exe') -or `
    + `($_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*arrancar-servidor*') -or `
    + `($_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*KouzinaLocal*--servidor*') -or `
    + `($_.Name -eq 'node.exe' -and $_.CommandLine -like '*kouzina-*.mjs*')) } | `
    + `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;

  return {
    async stop() {
      // Primero se avisa al bucle de arranque para que no relance el servidor que vamos a parar.
      try { write(STOP, ''); } catch (_) {}
      try { const pid = Number(fs.readFileSync(PID, 'utf8')); if (pid && pid !== process.pid) process.kill(pid); } catch (_) {}
      // Nunca a sí mismo: si se abre desde un acceso directo llamado «Kouzina Local»,
      // la ventana de este instalador también se titula así.
      const notMe = ['/FI', `PID ne ${process.pid}`];
      run('taskkill', ['/FI', 'WINDOWTITLE eq Kouzina Local*', ...notMe, '/T', '/F']);
      run('taskkill', ['/FI', 'WINDOWTITLE eq Kouzina Print Bridge*', ...notMe, '/T', '/F']);
      powershell(killScript());
      await sleep(1500);
      // Si sigue respondiendo, el servidor antiguo corre como administrador: se pide permiso.
      if (await serverInfo()) {
        console.log('  Windows pedirá permiso para cerrar la versión anterior de Kouzina Local. Acepta.');
        run('powershell', ['-NoProfile', '-Command', `Start-Process powershell -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','${encoded(killScript())}'`]);
        await sleep(1500);
      }
    },
    retryCopy: () => powershell(killScript()),
    autostart() {
      // Sustituye al instalador antiguo.
      remove(path.join(STARTUP, 'Kouzina Print Bridge.cmd'));
      // Si el servidor se cae, se relanza: a los 10 s las dos primeras veces, luego cada
      // 2 minutos, y tras 8 caídas seguidas se para (el motivo queda en kouzina-local.log).
      // chcp 65001: la ruta y el nombre pueden llevar tildes o eñes (C:\Users\José).
      write(RUNNER, [
        '@echo off', 'chcp 65001 >nul', `title ${plain(NAME)} - servidor del local (no cerrar)`, 'set n=0', ':loop',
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
      write(STARTUP_CMD, `@echo off\r\nchcp 65001 >nul\r\nstart "Kouzina Local" /min cmd /d /c "${RUNNER}"\r\n`);
      if (run('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=Kouzina Local']).status !== 0) {
        console.log('  Windows pedirá permiso para abrir el puerto 9101 a las tablets del local. Acepta.');
        run('powershell', ['-NoProfile', '-Command', "Start-Process netsh -Verb RunAs -Wait -ArgumentList 'advfirewall firewall add rule name=\"Kouzina Local\" dir=in action=allow protocol=TCP localport=9101 profile=private,domain'"]);
      }
    },
    start() {
      remove(STOP);
      // /s: cmd quita solo las comillas de fuera, así las rutas con espacios
      // (p. ej. C:\Users\JUAN CARLOS\...) llegan enteras.
      detached('cmd', ['/d', '/s', '/c', `"start "Kouzina Local" /min cmd /d /c "${RUNNER}""`], { windowsVerbatimArguments: true });
    },
    icon() {
      const icon = path.join(CODE, 'icono.ico'), made = path.join(HOME, 'accesos.txt');
      powershell(`$ErrorActionPreference = 'SilentlyContinue'; $shell = New-Object -ComObject WScript.Shell; $made = @()
        foreach ($dir in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) { if ($dir) {
          $l = $shell.CreateShortcut((Join-Path $dir ${quote(`${manifest.archivo}.lnk`)}))
          $l.TargetPath = ${quote(EXE)}; $l.Arguments = '--abrir'; $l.WorkingDirectory = ${quote(HOME)}; $l.IconLocation = ${quote(`${icon},0`)}; $l.WindowStyle = 7; $l.Description = ${quote(manifest.producto)}; $l.Save(); $made += $l.FullName
        } }
        [IO.File]::WriteAllLines(${quote(made)}, [string[]]$made)`);
      const reg = (name, value, type = 'REG_SZ') => run('reg', ['add', UNINSTALL, '/f', '/v', name, '/t', type, '/d', value]);
      reg('DisplayName', manifest.cliente ? `${NAME} (Kouzina Local)` : 'Kouzina Local'); reg('DisplayVersion', `${VERSION} (${BUILD})`); reg('DisplayIcon', icon);
      reg('Publisher', manifest.fabricante || 'Kouzina'); reg('InstallLocation', HOME); reg('UninstallString', `"${EXE}" --desinstalar`); reg('NoModify', '1', 'REG_DWORD'); reg('NoRepair', '1', 'REG_DWORD');
      let list = []; try { list = fs.readFileSync(made, 'utf8').split(/\r?\n/).filter(Boolean); } catch (_) {}
      remove(made);
      return list;
    },
    browser() {
      // Con Chrome, Edge o Brave de navegador habitual se abre en su propia ventana, sin barra de direcciones.
      const query = (key, value) => (output('reg', ['query', key, ...value]).match(/REG_\w+\s+(.+)/) || [])[1]?.trim() || '';
      const id = query('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice', ['/v', 'ProgId']);
      const name = /^ChromeHTML/i.test(id) ? 'chrome.exe' : /^MSEdgeHTM/i.test(id) ? 'msedge.exe' : /^BraveHTML/i.test(id) ? 'brave.exe' : '';
      const exe = name && ['HKCU', 'HKLM'].map(root => query(`${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`, ['/ve'])).find(p => p && fs.existsSync(p));
      if (exe) detached(exe, [`--app=${URL_APP}`]); else run('cmd', ['/c', 'start', '', URL_APP]);
    },
    undo() { remove(STARTUP_CMD); run('reg', ['delete', UNINSTALL, '/f']); },
    failed(error) {
      remove(STOP);
      // El icono abre la ventana minimizada: el fallo se enseña en un aviso.
      if (args.includes('--abrir')) powershell(`Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show(${quote(error.message || error)}, ${quote(NAME)})`);
    },
  };
})();

const linux = (() => {
  const CONFIG = process.env.XDG_CONFIG_HOME || path.join(USER, '.config');
  const UNIT = path.join(CONFIG, 'systemd', 'user', 'kouzina-local.service');
  const AUTOSTART = path.join(CONFIG, 'autostart', 'kouzina-local.desktop');
  const MENU = path.join(process.env.XDG_DATA_HOME || path.join(USER, '.local', 'share'), 'applications', 'kouzina-local.desktop');
  const systemctl = (...a) => run('systemctl', ['--user', ...a]).status === 0;
  const hasSystemd = () => systemctl('show-environment');
  const line = s => String(s).replace(/[\r\n]/g, ' ');
  // Entre comillas y con lo especial escapado, como piden systemd y los .desktop.
  const quoted = s => `"${s.replace(/["\\$`]/g, '\\$&').replace(/%/g, '%%')}"`;
  return {
    async stop() {
      systemctl('stop', 'kouzina-local.service');
      try { const pid = Number(fs.readFileSync(PID, 'utf8')); if (pid && pid !== process.pid) process.kill(pid); } catch (_) {}
      run('pkill', ['-f', 'kouzina-local/kouzina-local.mjs']); // el instalador antiguo, con Node aparte
      for (let i = 0; i < 10 && await serverInfo(); i++) await sleep(500);
    },
    autostart() {
      if (hasSystemd()) {
        write(UNIT, `[Unit]\nDescription=${line(NAME)}: servidor del local (Kouzina Local)\nAfter=network-online.target\n\n[Service]\nExecStart=${quoted(EXE)} --servidor\nRestart=on-failure\nRestartSec=5\n\n[Install]\nWantedBy=default.target\n`);
        remove(AUTOSTART);
        systemctl('daemon-reload'); systemctl('enable', 'kouzina-local.service');
        // Que arranque al encender aunque nadie inicie sesión.
        run('loginctl', ['enable-linger']);
      } else write(AUTOSTART, `[Desktop Entry]\nType=Application\nName=${line(NAME)}\nExec=${quoted(EXE)} --servidor\nX-GNOME-Autostart-enabled=true\n`);
    },
    start() { if (!(fs.existsSync(UNIT) && systemctl('restart', 'kouzina-local.service'))) detached(EXE, ['--servidor']); },
    icon() {
      write(MENU, `[Desktop Entry]\nType=Application\nName=${line(NAME)}\nComment=${line(manifest.producto)}\nExec=${quoted(EXE)} --abrir\nIcon=${path.join(CODE, 'icono.png')}\nTerminal=false\nCategories=Office;\n`);
      run('update-desktop-database', [path.dirname(MENU)]);
      return [MENU];
    },
    browser() {
      const id = output('xdg-settings', ['get', 'default-web-browser']);
      const names = /chrome/i.test(id) ? ['google-chrome', 'google-chrome-stable'] : /chromium/i.test(id) ? ['chromium', 'chromium-browser'] : /edge/i.test(id) ? ['microsoft-edge'] : /brave/i.test(id) ? ['brave-browser'] : [];
      const cmd = names.find(n => output('which', [n]));
      if (cmd) detached(cmd, [`--app=${URL_APP}`]); else detached('xdg-open', [URL_APP]);
    },
    undo() { systemctl('disable', '--now', 'kouzina-local.service'); remove(UNIT); remove(AUTOSTART); systemctl('daemon-reload'); },
    failed(error) { run('notify-send', [NAME, String(error.message || error)]); },
  };
})();

const mac = (() => {
  const LABEL = 'tech.quailabs.kouzina-local';
  const PLIST = path.join(USER, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  const domain = () => `gui/${process.getuid()}`;
  const xml = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const plist = body => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n${body}</dict></plist>\n`;
  const shell = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const say = (kind, text) => run('osascript', ['-e', 'on run a', '-e', kind === 'aviso' ? 'display notification (item 1 of a) with title (item 2 of a)' : 'display dialog (item 1 of a) with title (item 2 of a) buttons {"Cerrar"} default button 1 with icon stop', '-e', 'end run', text, NAME], { timeout: 120000 });
  return {
    async stop() {
      say('aviso', 'Instalando. La app se abrirá sola en unos segundos.');
      if (run('launchctl', ['bootout', `${domain()}/${LABEL}`]).status !== 0) run('launchctl', ['unload', PLIST]);
      for (let i = 0; i < 20 && await serverInfo(); i++) await sleep(500);
    },
    autostart() {
      write(PLIST, plist(`  <key>Label</key><string>${LABEL}</string>\n  <key>ProgramArguments</key><array><string>${xml(EXE)}</string><string>${xml(path.join(CODE, 'instalador.cjs'))}</string><string>--servidor</string></array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n  <key>ProcessType</key><string>Interactive</string>\n  <key>StandardErrorPath</key><string>${xml(path.join(HOME, 'arranque.log'))}</string>\n`));
    },
    start() {
      if (run('launchctl', ['print', `${domain()}/${LABEL}`]).status === 0) run('launchctl', ['kickstart', `${domain()}/${LABEL}`]);
      else if (run('launchctl', ['bootstrap', domain(), PLIST]).status !== 0) run('launchctl', ['load', '-w', PLIST]);
    },
    icon() {
      // Una aplicación pequeña que solo abre el programa ya instalado.
      const make = folder => {
        const app = path.join(folder, `${manifest.archivo}.app`), file = path.join(app, 'Contents', 'MacOS', 'abrir');
        remove(app);
        write(path.join(app, 'Contents', 'Info.plist'), plist(`  <key>CFBundleName</key><string>${xml(NAME)}</string>\n  <key>CFBundleDisplayName</key><string>${xml(NAME)}</string>\n  <key>CFBundleIdentifier</key><string>${LABEL}.abrir</string>\n  <key>CFBundlePackageType</key><string>APPL</string>\n  <key>CFBundleShortVersionString</key><string>${VERSION}</string>\n  <key>CFBundleExecutable</key><string>abrir</string>\n  <key>CFBundleIconFile</key><string>icono</string>\n  <key>LSUIElement</key><true/>\n  <key>LSArchitecturePriority</key><array><string>${process.arch === 'arm64' ? 'arm64' : 'x86_64'}</string></array>\n`));
        write(file, `#!/bin/sh\nexec ${shell(EXE)} ${shell(path.join(CODE, 'instalador.cjs'))} --abrir\n`, 0o755);
        write(path.join(app, 'Contents', 'Resources', 'icono.icns'), asset('icono.icns'));
        return [app];
      };
      try { return make(process.env.KOUZINA_APPLICATIONS || '/Applications'); } catch (_) { return make(path.join(USER, 'Applications')); }
    },
    browser() { run('open', [URL_APP]); },
    undo() { run('launchctl', ['bootout', `${domain()}/${LABEL}`]); remove(PLIST); },
    failed(error) { say('error', String(error.message || error)); },
  };
})();

const system = WIN ? windows : MAC ? mac : linux;

// ── Servidor ─────────────────────────────────────────────────────────────────

// Todo lo que escribe el servidor queda también en kouzina-local.log (la ventana
// minimizada se cierra si el servidor cae y el motivo se perdería).
function logToFile() {
  try { if (fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, LOG + '.1'); } catch (_) {}
  const save = (prefix, values) => { try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${prefix}${values.map(a => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`); } catch (_) {} };
  const log = console.log.bind(console), err = console.error.bind(console);
  console.log = (...a) => { save('', a); log(...a); };
  console.error = (...a) => { save('ERROR ', a); err(...a); };
  process.on('uncaughtException', error => { console.error('Kouzina Local se detuvo:', error); process.exit(1); });
}

async function serve() {
  extract();
  logToFile();
  fs.writeFileSync(PID, String(process.pid));
  process.title = `${NAME} - servidor del local`;
  process.env.KOUZINA_BUILD = BUILD;
  try {
    await loadLocal().main(process.argv);
  } catch (error) {
    if (error.code === 'EADDRINUSE') { console.log('Kouzina Local ya está en marcha en este ordenador.'); process.exit(0); }
    console.error('Kouzina Local no pudo arrancar:', error.message);
    process.exit(1);
  }
}

async function open() {
  if (!await serverInfo()) { system.start(); if (!await waitFor(Boolean, 40)) throw new Error(`El servidor no responde. El motivo está en ${LOG}`); }
  system.browser();
}

// ── Instalar y quitar ────────────────────────────────────────────────────────

// Windows tarda un poco en soltar el .exe de la copia que acabamos de parar.
async function copyExe() {
  if (MAC || path.resolve(process.execPath).toLowerCase() === EXE.toLowerCase()) return;
  for (let i = 0; ; i++) {
    try { fs.copyFileSync(process.execPath, EXE); fs.chmodSync(EXE, 0o755); return; }
    catch (error) {
      if (i === 5) system.retryCopy?.();
      if (i >= 19 || !['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'].includes(error.code)) {
        throw new Error(['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'].includes(error.code) ? `No se pudo actualizar ${EXE} porque está en uso. Cierra todas las ventanas de Kouzina Local (o reinicia el ordenador) y vuelve a abrir este archivo.` : `No se pudo copiar a ${EXE}: ${error.message}`);
      }
      await sleep(1000);
    }
  }
}

// Borra los programas de compilaciones anteriores (si alguno sigue bloqueado, se queda
// para la próxima) y lo que dejaron los instaladores antiguos. Nunca los datos.
function cleanOld() {
  for (const name of fs.readdirSync(HOME)) {
    const old = /^KouzinaLocal.*(\.exe)?$/i.test(name) ? name.toLowerCase() !== path.basename(EXE).toLowerCase() : /^v\d+\.\d+\.\d+-[0-9a-f]{8}$/.test(name) ? name !== path.basename(CODE) : ['app', 'src', 'conectar-impresora.sh'].includes(name) || /^[\w-]+\.mjs$/.test(name);
    if (old) remove(path.join(HOME, name));
  }
  if (MAC) for (const name of fs.readdirSync(path.dirname(EXE))) if (name !== path.basename(EXE)) remove(path.join(path.dirname(EXE), name));
}

function makeIcons() {
  const before = readJson(LINKS) || [];
  const now = system.icon();
  // Si cambia el nombre del cliente, el icono anterior sobra.
  for (const file of before) if (!now.includes(file)) remove(file);
  fs.writeFileSync(LINKS, JSON.stringify(now));
}

async function install() {
  if (!WIN && process.getuid() === 0 && !process.env.KZ_ALLOW_ROOT) throw new Error('Ábrelo con tu usuario normal, sin sudo.');
  const rule = ' ' + '='.repeat(62);
  console.log(`\n${rule}\n   ${NAME} · servidor del local\n   Kouzina Local ${VERSION} (compilación ${BUILD})\n   TPV sin internet, impresoras y cajón\n${rule}\n`);
  await system.stop();
  fs.mkdirSync(HOME, { recursive: true });
  await copyExe();
  extract();
  system.autostart();
  system.start();
  const up = await waitFor(info => info?.build === BUILD, 30);
  try { makeIcons(); } catch (error) { console.log(` No se pudo crear el icono: ${error.message}`); }
  if (up) cleanOld();
  console.log(up
    ? ` ${NAME} está instalado y funcionando. Arranca solo al encender el ordenador.\n`
    : ` ${NAME} está instalado, pero aún no responde. Reinicia el ordenador y vuelve a abrir\n ${URL_APP}. Si sigue sin abrir, mira el registro:\n   ${LOG}\n`);
  console.log(` 1) EN ESTE ORDENADOR: abre el icono «${manifest.archivo}» o ${URL_APP}`);
  console.log('    Owner > Configuración > Hardware e impresoras: asigna las impresoras.\n');
  console.log(' 2) TABLETS Y MÓVILES DEL EQUIPO (mismo wifi) abren:');
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal).map(i => i.address);
  for (const ip of ips) console.log(`    http://${ip}:${PORT}`);
  if (!WIN && !MAC) console.log(`    Si usas cortafuegos: sudo ufw allow ${PORT}/tcp`);
  console.log(`\n Los datos del local (pedidos y registro de facturas) se guardan en\n   ${DATA}\n   No los borres: la normativa obliga a conservar el registro de facturación.\n`);
  if (!process.env.KOUZINA_NO_ABRIR) system.browser();
  if (!up && !WIN) throw new Error(`el servidor no responde. El motivo está en ${LOG}`);
  if (WIN) await pressEnter(` Pulsa Enter para cerrar esta ventana (${NAME} sigue funcionando).`);
}
const pressEnter = message => new Promise(done => { console.log(message); process.stdin.resume(); process.stdin.once('data', done); process.stdin.once('end', done); });

async function uninstall() {
  await system.stop();
  system.undo();
  for (const file of readJson(LINKS) || []) remove(file);
  for (const name of fs.existsSync(HOME) ? fs.readdirSync(HOME) : []) if (/^v\d/.test(name) || name === 'accesos.json') remove(path.join(HOME, name));
  console.log(`${NAME} desinstalado. Ya no arranca al encender el ordenador.`);
  console.log(`Los datos del local se conservan en ${DATA}`);
  console.log(`Puedes borrar la carpeta ${HOME} cuando quieras.`);
}

// Si algo falla, la ventana se queda abierta para que se pueda leer el motivo.
async function fail(error) {
  if (!args.includes('--servidor')) system.failed(error); // sin esto, no volvería a arrancar la versión que ya había
  console.error(`\n ${NAME}: ${error.message || error}\n`);
  if (WIN && !args.includes('--servidor') && !args.includes('--abrir')) await pressEnter(' Pulsa Enter para cerrar esta ventana.');
  process.exit(1);
}

(async () => {
  if (args.includes('--show-token') || args.includes('--show-urls')) { extract(); return loadLocal().main(process.argv); }
  if (args.includes('--servidor')) return serve();
  if (args.includes('--abrir')) { await open(); return process.exit(0); }
  if (args.includes('--desinstalar')) await uninstall(); else await install();
  return process.exit(0);
})().catch(fail);
