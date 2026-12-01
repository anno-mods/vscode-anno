import * as fs from 'fs';
import * as sax from 'sax';
import { StringDecoder } from 'string_decoder';
import type { IAsset } from '../anno/xml';
import { appendEnglishName, boundedEnglishName, hasDisplayName } from './assetNames';

/** Read only asset headers, without constructing the complete game export tree. */
function collector(onlyEnglish = false) {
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
    if (!onlyEnglish && depth === 2 && tags[tags.length - 2] === 'Values') {
      current.properties.add(tag.name);
    }
    const header = depth === 1 && ['Template', 'BaseAssetGUID'].includes(tag.name) ? tag.name
      : depth === 3 && tags[tags.length - 2] === 'Standard' && tags[tags.length - 3] === 'Values'
        && ['GUID', 'Name'].includes(tag.name) ? 'Values/Standard/' + tag.name
        : depth === 5 && tags.slice(-5).join('/') === 'Values/Text/LocaText/English/Text' ? 'english' : undefined;
    if (header) { current.capture = header; current.captureDepth = tags.length; }
  };
  parser.ontext = value => {
    const current = active[active.length - 1];
    if (current?.capture && current.captureDepth === tags.length) {
      current.text[current.capture] = current.capture === 'english'
        ? appendEnglishName(current.text.english ?? '', value) : (current.text[current.capture] ?? '') + value;
    }
  };
  parser.oncdata = parser.ontext;
  parser.onclosetag = name => {
    const current = active[active.length - 1];
    if (name === 'Asset' && current?.depth === tags.length) {
      const guid = current.text['Values/Standard/GUID']?.trim();
      if (guid && onlyEnglish) {
        const english = boundedEnglishName(current.text.english ?? '');
        if (english) { assets.push({ guid, english }); }
      } else if (guid) {
        const propertyKey = [...current.properties].sort().join(';');
        let properties = propertyLists.get(propertyKey);
        if (!properties) { properties = [...current.properties]; propertyLists.set(propertyKey, properties); }
        const asset: IAsset = { guid, properties, template: current.text.Template?.trim() || undefined,
          baseAsset: current.text.BaseAssetGUID?.trim() || undefined,
          name: current.text['Values/Standard/Name']?.trim() || undefined };
        const english = hasDisplayName(asset) && boundedEnglishName(current.text.english ?? '');
        if (english) { asset.english = english; }
        assets.push(asset);
      }
      active.pop();
    }
    if (current?.captureDepth === tags.length) { current.capture = undefined; current.captureDepth = undefined; }
    tags.pop();
  };
  return { parser, assets, finish() { if (tags.length || roots !== 1) { throw new Error('Incomplete XML asset document.'); } return assets; } };
}

export function parseAssetSymbols(text: string | Uint8Array): IAsset[] {
  const { parser, finish } = collector();
  parseXml(text, parser);
  return finish();
}

export function readAssetSymbols(filename: string): IAsset[] {
  const { parser, finish } = collector();
  readXml(filename, parser);
  return finish();
}

/** Fill missing native labels without building another complete symbol index. */
export function readInlineEnglishNames(filename: string, assets: IAsset[]): void {
  inlineEnglishNames(parser => readXml(filename, parser), assets);
}

export function parseInlineEnglishNames(data: Uint8Array, assets: IAsset[]): void {
  inlineEnglishNames(parser => parseXml(data, parser), assets);
}

function inlineEnglishNames(read: (parser: sax.SAXParser) => void, assets: IAsset[]): void {
  const { parser, finish } = collector(true);
  read(parser);
  const names = new Map(finish().map(asset => [asset.guid, asset.english]));
  for (const asset of assets) {
    if (hasDisplayName(asset) && !asset.english && names.has(asset.guid)) { asset.english = names.get(asset.guid); }
  }
}

/** Stream only short labels for known regular assets; never retain the localization table. */
export function readEnglishNames(filename: string, assets: IAsset[]): void {
  englishNames(parser => readXml(filename, parser), assets);
}

export function parseEnglishNames(data: Uint8Array, assets: IAsset[]): void {
  englishNames(parser => parseXml(data, parser), assets);
}

function englishNames(read: (parser: sax.SAXParser) => void, assets: IAsset[]): void {
  const byGuid = new Map(assets.filter(hasDisplayName).map(asset => [asset.guid, asset]));
  const parser = sax.parser(true, { trim: false, normalize: false });
  let depth = 0;
  let current: { depth: number; guid: string; text: string; capture?: string } | undefined;
  const names = new Map<string, string>();
  let hasEnglishExport = false;
  parser.onerror = error => { throw error; };
  parser.onopentag = tag => {
    depth++;
    if (!current && tag.name === 'Text') { current = { depth, guid: '', text: '' }; }
    else if (current && depth === current.depth + 1) { current.capture = tag.name; }
  };
  parser.ontext = text => {
    if (!current || depth !== current.depth + 1) { return; }
    if (current.capture === 'GUID') { current.guid += text; }
    else if (current.capture === 'Text') { current.text = appendEnglishName(current.text, text); }
  };
  parser.oncdata = parser.ontext;
  parser.onclosetag = () => {
    if (current?.depth === depth) {
      const guid = current.guid.trim(), english = boundedEnglishName(current.text);
      if (guid) { hasEnglishExport = true; }
      if (byGuid.has(guid) && english) { names.set(guid, english); }
      current = undefined;
    }
    depth--;
  };
  read(parser);
  // Do not publish partial results when an optional text export is malformed.
  // A populated export is authoritative; inline English is for partial extractions.
  if (hasEnglishExport) { for (const asset of byGuid.values()) { delete asset.english; } }
  for (const [guid, english] of names) { byGuid.get(guid)!.english = english; }
}

/** Decode byte chunks separately so large exports need no full UTF-8 string copy. */
function parseXml(data: string | Uint8Array, parser: sax.SAXParser): void {
  const size = 256 * 1024;
  if (typeof data === 'string') {
    for (let offset = 0; offset < data.length; offset += size) { parser.write(data.slice(offset, offset + size)); }
  } else {
    const decoder = new StringDecoder('utf8');
    const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    for (let offset = 0; offset < buffer.length; offset += size) { parser.write(decoder.write(buffer.subarray(offset, offset + size))); }
    parser.write(decoder.end());
  }
  parser.close();
}

function readXml(filename: string, parser: sax.SAXParser): void {
  const descriptor = fs.openSync(filename, 'r');
  try {
    const decoder = new StringDecoder('utf8');
    const buffer = Buffer.alloc(256 * 1024);
    let count: number;
    while ((count = fs.readSync(descriptor, buffer, 0, buffer.length, null)) > 0) { parser.write(decoder.write(buffer.subarray(0, count))); }
    parser.write(decoder.end()).close();
  } finally { fs.closeSync(descriptor); }
}

/** Remove predicates without treating their quoted slashes as path separators. */
function patchPath(value: string): { steps: string[]; predicates: string[]; simple: boolean } {
  let clean = '', predicate = '', depth = 0, quote = '';
  const predicates: string[] = [];
  for (const character of value) {
    if (quote) {
      if (depth) { predicate += character; } else { clean += character; }
      if (character === quote) { quote = ''; }
    } else if (character === '"' || character === "'") {
      quote = character;
      if (depth) { predicate += character; } else { clean += character; }
    } else if (character === '[') {
      if (depth++) { predicate += character; }
    } else if (character === ']') {
      if (!depth) { return { steps: [], predicates, simple: false }; }
      if (--depth) { predicate += character; } else {
        if (clean.split('/').filter(Boolean).pop()?.trim() === 'Asset') { predicates.push(predicate); }
        predicate = '';
      }
    } else if (depth) { predicate += character; }
    else { clean += character; }
  }
  const steps = clean.split('/').filter(Boolean);
  return { steps, predicates, simple: !quote && !depth && !clean.includes('//')
    && steps.every(step => /^[A-Za-z_][\w.-]*$/.test(step) || step === '.' || step === '..') };
}

/** Only changes to asset structure can invalidate property capabilities. */
export function parseAssetPatchTargets(text: string): string[] {
  interface Patch { depth: number; guid?: string; selected: string[]; operation: string; uncertain: boolean; body: string[][]; }
  const targets = new Set<string>(), tags: string[] = [], patches: Patch[] = [];
  const parser = sax.parser(true);
  parser.onerror = error => { throw error; };
  parser.onopentag = tag => {
    tags.push(tag.name);
    if (tag.name === 'ModOp') {
      const attributes = tag.attributes as Record<string, string>;
      const shorthand = ['Add', 'Merge', 'Replace', 'Append', 'Prepend', 'Remove'].find(name => attributes[name] !== undefined);
      const operation = (shorthand ?? attributes.Type ?? '').toLowerCase();
      let value = attributes[shorthand ?? 'Path'] ?? '/';
      let guid = /^\d+$/.test(attributes.GUID ?? '') ? attributes.GUID : undefined;
      let base = attributes.Property ? ['Values', attributes.Property] : shorthand && guid ? ['Values'] : [];
      const shortcut = value.match(/^@(\d+)(?=\/|$)/);
      if (shortcut) { guid = shortcut[1]; value = value.slice(shortcut[0].length) || '/'; base = ['Values']; }
      const parsed = patchPath(value);
      // An equality inside OR/not/another predicate must not identify one exact target.
      guid ??= parsed.predicates.map(predicate => predicate.match(/^\s*(?:Values\/Standard\/GUID|Standard\/GUID)\s*=\s*(['"])(\d+)\1\s*$/)?.[2]).find(Boolean);
      const steps = parsed.steps;
      // A leading //Asset is a definite asset anchor when the GUID predicate is exact.
      const anchored = steps[0] === 'Asset' || steps.includes('Values');
      let uncertain = !parsed.simple && !(value.startsWith('//Asset[') && !value.slice(2).replace(/\[[\s\S]*\]/g, '').includes('//') && parsed.steps.every(step => /^[A-Za-z_][\w.-]*$/.test(step)));
      const selected: string[] = anchored ? [] : [...base];
      for (const step of steps) { if (step === '..') { if (!selected.length) { uncertain = true; } selected.pop(); } else if (step !== '.') { selected.push(step); } }
      if (selected[0] === 'Asset') { selected.shift(); }
      patches.push({ depth: tags.length, guid, selected, operation, uncertain, body: [] });
      return;
    }
    const current = patches[patches.length - 1];
    if (current && tags.length <= current.depth + 3) { current.body.push(tags.slice(current.depth)); }
  };
  parser.onclosetag = name => {
    const current = patches[patches.length - 1];
    if (name === 'ModOp' && current?.depth === tags.length) {
      patches.pop();
      const { guid, selected, operation, body } = current;
      if (guid) {
        const known = ['add', 'merge', 'replace', 'append', 'prepend', 'remove', 'addnextsibling', 'addprevsibling', 'addafter', 'addbefore'];
        const siblings = ['replace', 'append', 'prepend', 'addnextsibling', 'addprevsibling', 'addafter', 'addbefore'].includes(operation);
        let changes = current.uncertain || !known.includes(operation);
        if (!changes && selected[0] === 'Values') {
          changes = selected.length === 1 ? operation === 'remove' || siblings || body.some(path => path[0] !== 'Standard' || path[1] === 'GUID')
            : selected.length === 2 && (operation === 'remove' || siblings);
          // Renaming an asset GUID changes the identities used by inherited references.
          changes ||= selected[1] === 'Standard' && (selected[2] === 'GUID' || selected.length === 2 && body.some(path => path[0] === 'GUID'));
        } else if (!changes && ['Template', 'BaseAssetGUID'].includes(selected[0])) { changes = true; }
        else if (!changes && !selected.length) {
          changes = operation === 'remove' || siblings || body.some(path =>
            ['Template', 'BaseAssetGUID', 'Include', 'ModOp'].includes(path[0])
            || path[0] === 'Values' && path.length >= 2 && (path[1] !== 'Standard' || path[2] === 'GUID'));
        } else if (!changes) { changes = true; }
        if (changes) { targets.add(guid); }
      }
    }
    tags.pop();
  };
  parser.write(text).close();
  return [...targets];
}
