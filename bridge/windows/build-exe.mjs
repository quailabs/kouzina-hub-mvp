// Construye KouzinaLocal.exe, el instalador genérico de Windows (sin cliente).
//
//   node bridge/windows/build-exe.mjs            → dist/KouzinaLocal.exe
//
// Los ejecutables de cada cliente salen de la fábrica: node fabrica (ver fabrica/README.md).
import fs from 'node:fs';
import path from 'node:path';
import { openFactory } from '../../fabrica/lib/herencia.mjs';
import { build, DIST } from '../../fabrica/lib/construir.mjs';

const [result] = await build(openFactory(), '', { machines:['windows'], suelto:true });
const exe = path.join(DIST, 'KouzinaLocal.exe');
fs.copyFileSync(result.suelto, exe);
console.log(`\nListo: ${exe} (${(fs.statSync(exe).size / 1048576).toFixed(1)} MB)`);
