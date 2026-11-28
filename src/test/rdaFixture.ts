import * as fs from 'fs';
import * as path from 'path';
import { deflateSync } from 'zlib';

export function writeRda(file: string, names: string[], flags = 0, legacy = false) {
  const width = legacy ? 4 : 8, headerSize = legacy ? 1048 : 792, entrySize = 520 + width * 5;
  const integer = (buffer: Buffer, value: bigint, offset: number) => legacy
    ? buffer.writeUInt32LE(Number(value), offset) : buffer.writeBigUInt64LE(value, offset);
  const directory = Buffer.alloc(names.length * entrySize);
  names.forEach((name, i) => directory.write(name, i * entrySize, 520, 'utf16le'));
  const packed = (flags & 1) ? deflateSync(directory) : directory;
  if (flags & 2) {
    let state = legacy ? 0xA2C2A : 0x71C71C71;
    for (let i = 0; i + 1 < packed.length; i += 2) {
      state = (Math.imul(state, 214013) + 2531011) | 0;
      packed.writeUInt16LE(packed.readUInt16LE(i) ^ ((state >>> 16) & 0x7fff), i);
    }
  }
  const header = Buffer.alloc(headerSize);
  header.write(`Resource File V${legacy ? '2.0' : '2.2'}`, 0, legacy ? 'utf16le' : 'utf8');
  const blockOffset = headerSize + packed.length + ((flags & 4) ? width * 2 : 0);
  integer(header, BigInt(blockOffset), headerSize - width);
  const block = Buffer.alloc(8 + width * 3);
  block.writeUInt32LE(flags, 0); block.writeUInt32LE(names.length, 4);
  integer(block, BigInt(packed.length), 8);
  integer(block, BigInt(directory.length), 8 + width);
  integer(block, legacy ? 0xffffffffn : 0xffffffffffffffffn, 8 + width * 2);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, packed, Buffer.alloc((flags & 4) ? width * 2 : 0), block]));
}
