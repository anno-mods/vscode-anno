import { resolveTool } from '../tools/runtime';
import * as fs from 'fs';
import * as path from 'path';
import { deflateSync } from 'zlib';

/** Independent fixture writer, supporting payloads and all RDA block flag combinations. */
export function writeRda(file: string, files: string[] | Record<string, string | Buffer>, flags = 0, legacy = false): void {
  const width = legacy ? 4 : 8, headerSize = legacy ? 1048 : 792, entrySize = 520 + width * 5;
  const integer = (buffer: Buffer, value: bigint, offset: number) => legacy
    ? buffer.writeUInt32LE(Number(value), offset) : buffer.writeBigUInt64LE(value, offset);
  const pack = (input: Buffer) => {
    const data = Buffer.from(flags & 1 ? deflateSync(input) : input);
    if (flags & 2) {
      let state = legacy ? 0xA2C2A : 0x71C71C71;
      for (let i = 0; i + 1 < data.length; i += 2) {
        state = (Math.imul(state, 214013) + 2531011) | 0;
        data.writeUInt16LE(data.readUInt16LE(i) ^ ((state >>> 16) & 0x7fff), i);
      }
    }
    return data;
  };
  const entries = Array.isArray(files) ? files.map(name => [name, Buffer.alloc(0)] as const)
    : Object.entries(files).map(([name, content]) => [name, Buffer.isBuffer(content) ? content : Buffer.from(content)] as const);
  const directory = Buffer.alloc(entries.length * entrySize), payloads: Buffer[] = [];
  let payloadSize = 0;
  entries.forEach(([name, content], i) => {
    const encoded = Buffer.from(name, 'utf16le');
    if (encoded.length > 520) { throw new Error('Fixture filename exceeds the RDA field size'); }
    const entry = i * entrySize;
    encoded.copy(directory, entry);
    const stored = flags & 4 ? content : pack(content);
    integer(directory, BigInt(flags & 4 ? payloadSize : headerSize + payloadSize), entry + 520);
    integer(directory, BigInt(stored.length), entry + 520 + width);
    integer(directory, BigInt(content.length), entry + 520 + width * 2);
    payloads.push(stored); payloadSize += stored.length;
  });
  const rawPayload = Buffer.concat(payloads), payload = flags & 4 ? pack(rawPayload) : rawPayload;
  const packedDirectory = pack(directory), trailer = Buffer.alloc(flags & 4 ? width * 2 : 0);
  if (flags & 4) { integer(trailer, BigInt(payload.length), 0); integer(trailer, BigInt(rawPayload.length), width); }
  const header = Buffer.alloc(headerSize);
  header.write(`Resource File V${legacy ? '2.0' : '2.2'}`, 0, legacy ? 'utf16le' : 'utf8');
  integer(header, BigInt(headerSize + payload.length + packedDirectory.length + trailer.length), headerSize - width);
  const block = Buffer.alloc(8 + width * 3);
  block.writeUInt32LE(flags, 0); block.writeUInt32LE(entries.length, 4);
  integer(block, BigInt(packedDirectory.length), 8);
  integer(block, BigInt(directory.length), 8 + width);
  integer(block, legacy ? 0xffffffffn : 0xffffffffffffffffn, 8 + width * 2);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([header, payload, packedDirectory, trailer, block]));
}

/** Minimal complete extracted database for worker and registry tests. */
export function writeGameData(root: string, version: number, assets = '<Assets/>'): void {
  const base = version === 8 ? 'data/base/config/export' : 'data/config/export/main/asset';
  const files = new Map([
    [`${base}/assets.xml`, assets],
    [`${base}/templates.xml`, '<Templates><Template><Name>Product</Name><Properties><Standard/><Product/></Properties></Template></Templates>'],
    [`${base}/${version === 8 ? 'properties-meta.xml' : 'properties-toolone.xml'}`, '<Properties><Property><Name>Standard</Name></Property><Property><Name>Product</Name></Property></Properties>'],
    [`${base}/properties.xml`, '<Properties/>'],
    [version === 8 ? 'data/base/config/game/datasets.xml' : `${base}/datasets.xml`, '<DataSets/>']
  ]);
  for (const [relative, text] of files) {
    const file = path.join(root, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
  }
}

/** Keep current read/target capabilities while exercising the TypeScript index fallback. POSIX only. */
export function toolsWithFailingIndex(root: string, external: string): string {
  const tools = path.join(root, 'tools'); fs.mkdirSync(tools);
  const command = resolveTool(external, 'annomod').file.replace(/'/g, "'\\''");
  fs.writeFileSync(path.join(tools, 'annomod'), `#!/bin/sh
if [ "$1" = "index" ]; then exit 1; fi
exec '${command}' "$@"
`, { mode: 0o755 });
  return tools;
}
