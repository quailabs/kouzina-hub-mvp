// Unir este ordenador a la red de una impresora que conserva su IP de fábrica
// (p. ej. 192.168.123.100) sin tocar la impresora ni el router: se añade al
// adaptador que da salida a internet una segunda IP libre de esa red (/24).
// Necesita permisos de administrador: el sistema pide confirmación una vez.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isPrivateIPv4, localSubnets } from './kouzina-print-bridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Script de Linux (también se puede ejecutar a mano con sudo).
export const LINUX_SCRIPT = [path.join(HERE, 'conectar-impresora.sh'), path.join(HERE, 'linux', 'conectar-impresora.sh')].find(f => fs.existsSync(f));
const prefixOf = ip => String(ip).split('.').slice(0, 3).join('.');

// ¿La impresora está en una red /24 a la que este ordenador no pertenece?
export function isOffSubnet(host, subnets = localSubnets()) {
  return isPrivateIPv4(host) && !String(host).startsWith('127.') && !subnets.includes(prefixOf(host));
}

// Script de PowerShell (Windows) que elige una IP libre (de la .250 a la .200)
// y la añade, persistente, al adaptador con la ruta por defecto.
export function windowsScript(host) {
  const net = prefixOf(host), last = Number(String(host).split('.')[3]);
  return `$ErrorActionPreference = 'Stop'
$net = '${net}'
if (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -like "$net.*" }) { exit 0 }
$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
$idx = if ($route) { $route.InterfaceIndex } else { (Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object -First 1).ifIndex }
if (-not $idx) { exit 3 }
$ip = $null
foreach ($n in 250..200) {
  if ($n -eq ${last}) { continue }
  $cand = "$net.$n"
  $reply = (ping -n 1 -w 400 $cand) -match 'TTL='
  if (-not $reply -and -not (Get-NetNeighbor -IPAddress $cand -ErrorAction SilentlyContinue | Where-Object State -in 'Reachable','Stale','Permanent')) { $ip = $cand; break }
}
if (-not $ip) { exit 4 }
netsh interface ipv4 set interface $idx dhcpstaticipcoexistence=enabled | Out-Null
netsh interface ipv4 add address name=$idx address=$ip mask=255.255.255.0 | Out-Null
if ($LASTEXITCODE -ne 0) { exit 5 }
exit 0
`;
}

const runFile = (cmd, args, timeout = 120000) => new Promise(resolve => {
  execFile(cmd, args, { timeout, windowsHide: true }, (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, out: String(stdout) + String(stderr) }));
});

export async function joinPrinterNetwork(host, { platform = process.platform, run = runFile, subnets = localSubnets, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (!isPrivateIPv4(host)) return { ok: false, error: 'la IP de la impresora debe ser de la red local' };
  if (!isOffSubnet(host, subnets())) return { ok: true, already: true };
  if (platform === 'linux') return joinLinux(host, { run, subnets, wait });
  if (platform !== 'win32') return { ok: false, error: 'en Mac aún no se puede conectar solo a la red de la impresora; cambia la IP de la impresora a la red del router' };
  const file = path.join(os.tmpdir(), `kouzina-red-impresora-${process.pid}.ps1`);
  fs.writeFileSync(file, windowsScript(host));
  // Start-Process -Verb RunAs muestra el aviso de Windows (UAC) en este ordenador.
  const inner = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${file}"`;
  const r = await run('powershell', ['-NoProfile', '-Command',
    `try { $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '${inner.replace(/'/g, "''")}'; exit $p.ExitCode } catch { exit 10 }`]);
  try { fs.unlinkSync(file); } catch (_) {}
  if (r.code === 10) return { ok: false, error: 'Windows no dio permiso. Vuelve a intentarlo y pulsa «Sí» en el aviso' };
  if (r.code === 4) return { ok: false, error: `no se encontró una IP libre en la red ${prefixOf(host)}.x` };
  if (r.code !== 0) return { ok: false, error: `Windows no pudo añadir la red de la impresora (código ${r.code})` };
  for (let i = 0; i < 10; i++) { if (!isOffSubnet(host, subnets())) return { ok: true }; await wait(1000); }
  return { ok: false, error: 'se añadió la red, pero Windows aún no la muestra; espera unos segundos y vuelve a probar' };
}

// Linux: primero sin permisos (NetworkManager suele dejar al usuario de la
// sesión); si no, pkexec muestra la ventana de contraseña del escritorio.
async function joinLinux(host, { run, subnets, wait }) {
  const script = LINUX_SCRIPT;
  const manual = `ejecuta en una terminal: sh "${script || 'conectar-impresora.sh'}" ${host}`;
  if (!script) return { ok: false, error: `falta conectar-impresora.sh; reinstala Kouzina Local o ${manual}` };
  let r = await run('sh', [script, host]);
  if (r.code === 5) r = await run('pkexec', ['sh', script, host]);
  if (r.code === 4) return { ok: false, error: `no se encontró una IP libre en la red ${prefixOf(host)}.x` };
  if (r.code !== 0) return { ok: false, error: `Linux no dejó añadir la red de la impresora; ${manual}` };
  for (let i = 0; i < 10; i++) { if (!isOffSubnet(host, subnets())) return { ok: true }; await wait(1000); }
  return { ok: false, error: 'se añadió la red, pero aún no aparece; espera unos segundos y vuelve a probar' };
}
