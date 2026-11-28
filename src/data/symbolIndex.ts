import * as fs from 'fs';
import * as sax from 'sax';
import { StringDecoder } from 'string_decoder';
import type { IAsset } from '../anno/xml';

/** Read only asset headers, without constructing the complete game export tree. */
function collector() {
  const parser = sax.parser(true, { trim: false, normalize: false });
  const tags: string[] = [];
  const assets: IAsset[] = [];
  let roots = 0;
  parser.onerror = error => { throw error; };
  const propertyLists = new Map<string, string[]>();
  type Frame = { depth: number; text: Record<string, string>; capture?: string; captureDepth?: number; properties: Set<string> };
  const active: Frame[] = [];
  parser.onopentag = tag => {
    if (!tags.length) { roots++; }
    tags.push(tag.name);
    if (tag.name === 'Asset') { active.push({ depth: tags.length, text: {}, properties: new Set() }); }
    const current = active[active.length - 1];
    if (!current) { return; }
    const depth = tags.length - current.depth;
    if (depth === 2 && tags[tags.length - 2] === 'Values') {
      current.properties.add(tag.name);
    }
    const header = depth === 1 && ['Template', 'BaseAssetGUID'].includes(tag.name) ? tag.name
      : depth === 3 && tags[tags.length - 2] === 'Standard' && tags[tags.length - 3] === 'Values'
        && ['GUID', 'Name'].includes(tag.name) ? 'Values/Standard/' + tag.name : undefined;
    if (header) { current.capture = header; current.captureDepth = tags.length; }
  };
  parser.ontext = value => {
    const current = active[active.length - 1];
    if (current?.capture && current.captureDepth === tags.length) {
      current.text[current.capture] = (current.text[current.capture] ?? '') + value;
    }
  };
  parser.oncdata = parser.ontext;
  parser.onclosetag = name => {
    const current = active[active.length - 1];
    if (name === 'Asset' && current?.depth === tags.length) {
      const guid = current.text['Values/Standard/GUID']?.trim();
      if (guid) {
        const propertyKey = [...current.properties].sort().join(';');
        let properties = propertyLists.get(propertyKey);
        if (!properties) { properties = [...current.properties]; propertyLists.set(propertyKey, properties); }
        assets.push({ guid, properties, template: current.text.Template?.trim() || undefined,
          baseAsset: current.text.BaseAssetGUID?.trim() || undefined,
          name: current.text['Values/Standard/Name']?.trim() || undefined });
      }
      active.pop();
    }
    if (current?.captureDepth === tags.length) { current.capture = undefined; current.captureDepth = undefined; }
    tags.pop();
  };
  return { parser, assets, finish() { if (tags.length || roots !== 1) { throw new Error('Incomplete XML asset document.'); } return assets; } };
}

export function parseAssetSymbols(text: string): IAsset[] {
  const { parser, finish } = collector();
  parser.write(text).close();
  return finish();
}

export function readAssetSymbols(filename: string): IAsset[] {
  const { parser, finish } = collector();
  const descriptor = fs.openSync(filename, 'r');
  try {
    const decoder = new StringDecoder('utf8');
    const buffer = Buffer.alloc(256 * 1024);
    let count: number;
    while ((count = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) { parser.write(decoder.write(buffer.subarray(0, count))); }
    parser.write(decoder.end()).close();
    return finish();
  } finally { fs.closeSync(descriptor); }
}

/** Exact patch targets are uncertain capabilities until the loader evaluates their body. */
export function parseAssetPatchTargets(text: string): string[] {
  const targets = new Set<string>();
  const parser = sax.parser(true);
  parser.onerror = error => { throw error; };
  parser.onopentag = tag => {
    if (tag.name !== 'ModOp') { return; }
    const attributes = tag.attributes as Record<string, string>;
    if (/^\d+$/.test(attributes.GUID ?? '')) { targets.add(attributes.GUID); }
    const value = attributes.Path ?? attributes.Add ?? attributes.Merge ?? attributes.Replace ?? attributes.Remove ?? attributes.Append ?? attributes.Prepend ?? '';
    const guid = value.match(/^@(\d+)(?:\/|$)/)?.[1]
      ?? value.match(/(?:Values\/Standard\/GUID|Standard\/GUID)\s*=\s*(['"])(\d+)\1/)?.[2];
    if (guid) { targets.add(guid); }
  };
  parser.write(text).close();
  return [...targets];
}
