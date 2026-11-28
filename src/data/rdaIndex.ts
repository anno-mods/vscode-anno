import * as fs from 'fs';
import * as path from 'path';
import { inflateSync } from 'zlib';

const maxDirectorySize = 256 * 1024 * 1024;

/** Read archive directories only; file contents remain in the RDA until requested.
 * Format reference: https://github.com/lysanntranvouez/RDAExplorer/wiki/RDA-File-Format
 */
export function readRdaDirectory(filename: string): string[] {
  const fd = fs.openSync(filename, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const read = (offset: number, length: number) => {
      if (!Number.isSafeInteger(offset) || offset < 0 || length < 0 || length > maxDirectorySize || offset + length > size) {
        throw new Error(`Invalid RDA directory in ${filename}`);
      }
      const buffer = Buffer.alloc(length);
      if (fs.readSync(fd, buffer, 0, length, offset) !== length) { throw new Error(`Truncated RDA: ${filename}`); }
      return buffer;
    };
    const magic = read(0, 36);
    const legacy = magic.toString('utf16le') === 'Resource File V2.0';
    if (!legacy && magic.subarray(0, 18).toString() !== 'Resource File V2.2') {
      throw new Error(`Unsupported RDA: ${filename}`);
    }
    const width = legacy ? 4 : 8;
    const integer = (buffer: Buffer, offset: number): bigint => legacy
      ? BigInt(buffer.readUInt32LE(offset)) : buffer.readBigUInt64LE(offset);
    const first = legacy ? 1044 : 784;
    let offset = integer(read(first, width), 0);
    const visited = new Set<bigint>();
    const files: string[] = [];
    while (offset < BigInt(size)) {
      if (visited.has(offset)) { throw new Error(`Cyclic RDA directory: ${filename}`); }
      visited.add(offset);
      const header = read(Number(offset), 8 + width * 3);
      const flags = header.readUInt32LE(0), count = header.readUInt32LE(4);
      if (!(flags & 8)) {
        const packed = Number(integer(header, 8)), unpacked = Number(integer(header, 8 + width));
        const entrySize = 520 + width * 5;
        if (unpacked !== count * entrySize || unpacked > maxDirectorySize) {
          throw new Error(`Invalid RDA directory size: ${filename}`);
        }
        let directory = read(Number(offset) - packed - ((flags & 4) ? width * 2 : 0), packed);
        if (flags & 2) {
          let state = legacy ? 0xA2C2A : 0x71C71C71;
          for (let i = 0; i + 1 < directory.length; i += 2) {
            state = (Math.imul(state, 214013) + 2531011) | 0;
            directory.writeUInt16LE(directory.readUInt16LE(i) ^ ((state >>> 16) & 0x7fff), i);
          }
        }
        if (flags & 1) { directory = inflateSync(directory, { maxOutputLength: maxDirectorySize }); }
        if (directory.length !== unpacked) { throw new Error(`Truncated RDA directory: ${filename}`); }
        for (let i = 0; i < count; i++) {
          const name = directory.subarray(i * entrySize, i * entrySize + 520).toString('utf16le').split('\0')[0];
          files.push(name.replace(/\\/g, '/'));
        }
      }
      offset = integer(header, 8 + width * 2);
    }
    if (offset !== BigInt(size) && offset !== 0xffffffffn && offset !== 0xffffffffffffffffn) {
      throw new Error(`RDA directory points beyond the archive: ${filename}`);
    }
    return files;
  } finally { fs.closeSync(fd); }
}

export function anno1800Archives(folder: string): string[] {
  const list = (root: string) => {
    try {
      return fs.readdirSync(root, { withFileTypes: true }).filter(file => file.isFile() && /\.rda$/i.test(file.name))
        .map(file => path.join(root, file.name));
    } catch { return []; }
  };
  const direct = list(folder);
  return (direct.length ? direct : list(path.join(folder, 'maindata')))
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'en', { numeric: true, sensitivity: 'base' }));
}

const directories = new Map<string, { signature: string; files: Map<string, string> }>();

export function archiveSignature(archive: string): string {
  const stat = fs.statSync(archive);
  return JSON.stringify([path.resolve(archive), stat.size, stat.mtimeMs, stat.ctimeMs]);
}

export function findAnno1800File(folder: string, relativePath: string): { archive: string; relativePath: string } | undefined {
  for (const archive of anno1800Archives(folder).reverse()) {
    const signature = archiveSignature(archive);
    let index = directories.get(archive);
    if (index?.signature !== signature) {
      index = { signature, files: new Map(readRdaDirectory(archive).map(file => [file.toLowerCase(), file])) };
      directories.set(archive, index);
    }
    const file = index.files.get(relativePath.replace(/\\/g, '/').toLowerCase());
    if (file !== undefined) { return { archive, relativePath: file }; }
  }
  return undefined;
}
