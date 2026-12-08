import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import AnnoXml from '../../utils/annoXml';
import { applyCfgModifications } from '../../utils/cfgVariant';

interface SourceOptions {
  readGame?: (relative: string) => Promise<Buffer | undefined>;
  readLocal?: (filename: string) => Promise<string>;
  warn: (message: string) => void;
}

/** Resolve authored variants without writing generated CFG/FC/IFO files. */
export async function loadCfgSource(filename: string, text: string | undefined, options: SourceOptions,
  ancestors = new Set<string>()): Promise<string> {
  const absolute = path.resolve(filename);
  if (ancestors.has(absolute) || ancestors.size >= 16) { throw new Error(`Recursive CFG variant source: ${filename}`); }
  text ??= await (options.readLocal?.(absolute) ?? fs.promises.readFile(absolute, 'utf8'));
  if (!/\.cfg\.yaml$/i.test(filename)) { return text; }
  const document = yaml.load(text) as any;
  if (typeof document?.variant?.source !== 'string' || !document.variant.source.trim()) {
    throw new Error('CFG YAML requires variant.source');
  }
  const source = document.variant.source.replace(/\\/g, '/');
  let base: string;
  if (source.startsWith('${annoRda}/')) {
    if (!options.readGame) { throw new Error('Configure Anno 1800: Game Path to resolve ${annoRda}'); }
    const relative = source.slice('${annoRda}/'.length), bytes = await options.readGame(relative);
    if (!bytes) { throw new Error(`Missing CFG variant source: ${source}`); }
    base = bytes.toString('utf8');
  } else {
    if (source.includes('${')) { throw new Error(`Unsupported CFG variant source variable: ${source}`); }
    base = await loadCfgSource(path.resolve(path.dirname(absolute), source), undefined, options, new Set([...ancestors, absolute]));
  }
  const xml = AnnoXml.fromString(base);
  applyCfgModifications(xml, document.variant.modifications, options.warn);
  return xml.toString();
}

/** Follow the converter's IFO precedence: own sidecar, otherwise inherited + edits. */
export async function loadCfgInfo(filename: string, text: string | undefined, options: SourceOptions,
  ancestors = new Set<string>()): Promise<string | undefined> {
  if (!/\.cfg(?:\.yaml)?$/i.test(filename)) { return undefined; }
  const absolute = path.resolve(filename);
  if (ancestors.has(absolute) || ancestors.size >= 16) { throw new Error(`Recursive CFG variant source: ${filename}`); }
  const readLocal = options.readLocal ?? ((file: string) => fs.promises.readFile(file, 'utf8'));
  try { return await readLocal(absolute.replace(/\.cfg(?:\.yaml)?$/i, '.ifo')); }
  catch (error: any) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) { throw error; } }
  if (!/\.cfg\.yaml$/i.test(absolute)) { return undefined; }
  const document = yaml.load(text ?? await readLocal(absolute)) as any;
  if (typeof document?.variant?.source !== 'string') { return undefined; }
  const source = document.variant.source.replace(/\\/g, '/');
  let base: string | undefined;
  if (source.startsWith('${annoRda}/')) {
    base = (await options.readGame?.(source.slice('${annoRda}/'.length).replace(/\.cfg$/i, '.ifo')))?.toString('utf8');
  } else {
    base = await loadCfgInfo(path.resolve(path.dirname(absolute), source), undefined, options, new Set([...ancestors, absolute]));
  }
  if (!base) { return undefined; }
  const xml = AnnoXml.fromString(base);
  applyCfgModifications(xml, document.variant.ifo, options.warn);
  return xml.toString();
}
