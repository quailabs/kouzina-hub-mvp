// Zip sin dependencias que conserva los permisos de ejecución (hacen falta en Mac y Linux).
import zlib from 'node:zlib';
import { crc32 } from './imagen.mjs';

// entries: [{ name, data: Buffer, mode?: 0o755, stored?: true }]
export function zip(entries, date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const body = [], central = [];
  let offset = 0;
  for (const { name, data, mode = 0o644 } of entries) {
    const file = Buffer.from(name, 'utf8'), crc = crc32(data);
    const packed = data.length ? zlib.deflateRawSync(data, { level:data.length > 1e6 ? 6 : 9 }) : data;
    const store = packed.length >= data.length, content = store ? data : packed;
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0); common.writeUInt16LE(0x0800, 2); common.writeUInt16LE(store ? 0 : 8, 4); // 0x0800: nombres en UTF-8
    common.writeUInt16LE(time, 6); common.writeUInt16LE(day, 8);
    common.writeUInt32LE(crc, 10); common.writeUInt32LE(content.length, 14); common.writeUInt32LE(data.length, 18); common.writeUInt16LE(file.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, file]);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE((3 << 8) | 20, 4); // 3: hecho en Unix, para que valgan los permisos
    common.copy(entry, 6); entry.writeUInt32LE((((0o100000 | mode) << 16) >>> 0), 38); entry.writeUInt32LE(offset, 42);
    body.push(local, content); central.push(entry, file);
    offset += local.length + content.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(size, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...central, end]);
}
