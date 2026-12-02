import * as xmldoc from 'xmldoc';
import { parseAssetSymbols } from './symbolIndex';
import type { IAsset } from '../anno/xml';

/** 2070 stores DLC asset groups in separate XML exports referenced by FileName. */
export async function read2070Assets(read: (relative: string) => Promise<Uint8Array>): Promise<IAsset[]> {
  const seen = new Set<string>(), assets = new Map<string, IAsset>();
  const load = async (relative: string) => {
    relative = relative.replace(/\\/g, '/');
    if (seen.has(relative)) { return; }
    seen.add(relative);
    const data = await read(relative);
    for (const asset of parseAssetSymbols(data)) { assets.set(asset.guid, { ...asset, vanillaFile: relative }); }
    const visit = async (node: xmldoc.XmlElement): Promise<void> => {
      const file = node.name === 'Group' ? node.childNamed('FileName')?.val.trim() : undefined;
      if (file) { await load(file); }
      for (const child of node.children) { if (child.type === 'element') { await visit(child); } }
    };
    await visit(new xmldoc.XmlDocument(Buffer.from(data).toString('utf8')));
  };
  await load('data/config/game/assets.xml');
  return [...assets.values()];
}

/** English localization uses UTF-16 key=value files rather than texts_english.xml. */
export function parse2070Texts(data: Uint8Array): Record<string, string> {
  const bytes = Buffer.from(data);
  const text = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8');
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)=(.*)$/.exec(line);
    if (match) { result[match[1]] = match[2]; }
  }
  return result;
}
