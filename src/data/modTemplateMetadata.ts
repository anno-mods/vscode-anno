import * as fs from 'fs';
import { GameTarget, gameTargetArguments, nativeGameArgument } from '../tools/gameTarget';
import { anno1800Archives, archiveSignature } from './rdaIndex';
import * as path from 'path';
import * as xmldoc from 'xmldoc';
import { createHash } from 'crypto';
import { runTool } from '../tools/runtime';
import type { AssetMetadata, TemplateDefinition } from './assetMetadataModel';

interface OpenDocument { fileName: string; isDirty?: boolean; version: number; getText(): string; }
export interface TemplateOverlayOptions {
  modRoot: string;
  dependencies: string[];
  version: number;
  relativePath: string;
  original(): GameTarget | Promise<GameTarget>;
  /** Cheap identity of the selected game archives/metadata. Avoid resolving/extracting the original on cache hits. */
  sourceSignature?: string;
  external: string;
  storage: string;
  documents: readonly OpenDocument[];
  dependenciesUncertain?: boolean;
  changed?(): void;
}
interface Snapshot { signature: string; files: string[]; value: AssetMetadata; retryAfter?: number; }
interface DiskSnapshot { formatVersion: number; signature: string; files: string[]; templates: [string, TemplateDefinition][]; }
const formatVersion = 2;
const snapshots = new WeakMap<AssetMetadata, Map<string, Snapshot>>();
const documents = new WeakMap<object, number>();
let nextDocument = 0;
const absolute = (filename: string) => path.resolve(filename);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function stat(filename: string): unknown {
  try { const value = fs.statSync(filename); return [filename, value.size, value.mtimeMs, value.ctimeMs]; }
  catch { return [filename, 'missing']; }
}
function validDisk(value: any): value is DiskSnapshot {
  return value?.formatVersion === formatVersion && typeof value.signature === 'string'
    && Array.isArray(value.files) && value.files.every((file: unknown) => typeof file === 'string' && path.isAbsolute(file))
    && Array.isArray(value.templates) && value.templates.length > 0 && value.templates.every((entry: any) =>
      Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && entry[1] && entry[1].name === entry[0]
      && Array.isArray(entry[1].properties) && entry[1].properties.every((property: unknown) => typeof property === 'string')
      && (entry[1].modded === undefined || typeof entry[1].modded === 'boolean'));
}
function templateMap(text: string): Map<string, TemplateDefinition> {
  const templates = new Map<string, TemplateDefinition>();
  const visit = (node: xmldoc.XmlElement) => {
    if (node.name === 'Template') {
      const name = node.childNamed('Name')?.val;
      const properties = node.childNamed('Properties');
      if (name) { templates.set(name, { name, properties: properties?.children.filter(child => child.type === 'element').map(child => child.name) ?? [] }); }
    }
    for (const child of node.children) { if (child.type === 'element') { visit(child); } }
  };
  visit(new xmldoc.XmlDocument(text));
  return templates;
}
function templatesFromDisk(metadata: AssetMetadata, entries: [string, TemplateDefinition][]): Map<string, TemplateDefinition> {
  return new Map(entries.map(([name, template]) => [name, template.modded ? template : metadata.templates.get(name) ?? template]));
}

/** Evaluate patches using the real loader, caching normalized results and the stat-only include manifest. */
const inFlight = new WeakMap<AssetMetadata, Map<string, Promise<AssetMetadata>>>();
export async function effectiveTemplateMetadata(metadata: AssetMetadata, options: TemplateOverlayOptions): Promise<AssetMetadata> {
  // Serialise each mod context: duplicates share work, newer edits recheck their
  // fingerprint after the previous evaluation, preventing stale cache writes.
  const key = JSON.stringify([options.modRoot, options.dependencies, options.version, options.relativePath, options.storage]);
  let jobs = inFlight.get(metadata);
  if (!jobs) { jobs = new Map(); inFlight.set(metadata, jobs); }
  const previous = jobs.get(key);
  if (previous) { await previous; return effectiveTemplateMetadata(metadata, options); }
  const job = evaluateTemplateMetadata(metadata, options);
  jobs.set(key, job);
  try { return await job; }
  finally { if (jobs.get(key) === job) { jobs.delete(key); } }
}

async function evaluateTemplateMetadata(metadata: AssetMetadata, options: TemplateOverlayOptions): Promise<AssetMetadata> {
  const roots = [...options.dependencies, options.modRoot].map(absolute);
  const sources = roots.map(root => path.join(root, options.relativePath));
  const modinfos = roots.flatMap(root => ['modinfo.json', 'modinfo.jsonc'].map(name => path.join(root, name)));
  const dirty = new Map(options.documents.filter(document => document.isDirty).map(document => [absolute(document.fileName), document]));
  const key = JSON.stringify([formatVersion, options.version, roots, options.relativePath, absolute(options.external)]);
  let cache = snapshots.get(metadata);
  if (!cache) { cache = new Map(); snapshots.set(metadata, cache); }
  const previous = cache.get(key);
  const folder = path.join(options.storage, 'template-views');
  const cacheFile = path.join(folder, digest(key) + '.json');
  let disk: DiskSnapshot | undefined;
  if (!previous) {
    try { const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (validDisk(parsed)) { disk = parsed; } }
    catch { /* No snapshot: discover sources and evaluate the patch once. */ }
  }
  let original: GameTarget | undefined;
  let baseSignature: unknown = options.sourceSignature;
  if (baseSignature === undefined) {
    try {
      original = await options.original();
      if (typeof original === 'string') { baseSignature = stat(original); }
      else {
        const archives = anno1800Archives(original.source);
        baseSignature = archives.length ? archives.map(archiveSignature) : stat(path.join(original.source, original.path));
      }
    }
    catch { baseSignature = 'original unavailable'; }
  }
  const manifest = new Set([...sources, ...modinfos, ...(previous?.files ?? disk?.files ?? [])].map(absolute));
  const fingerprint = () => digest([formatVersion, baseSignature, options.version, roots, options.relativePath,
    options.dependenciesUncertain ?? false, [...manifest].sort().map(stat),
    [...dirty].filter(([filename]) => manifest.has(filename)).map(([filename, document]) => {
      let id = documents.get(document); if (!id) { id = ++nextDocument; documents.set(document, id); }
      return [filename, id, document.version];
    }).sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
    ['annomod'].flatMap(tool => [path.join(options.external, tool + '.exe'), path.join(options.external, tool),
      path.join(options.external, 'bin', `${process.platform}-${process.arch}`, tool)].map(stat))]);
  let signature = fingerprint();
  if (previous?.signature === signature && (!previous.retryAfter || previous.retryAfter > Date.now())) { return previous.value; }
  const relevantDirty = () => [...dirty.keys()].filter(filename => manifest.has(filename));
  if (disk?.signature === signature && !relevantDirty().length) {
    const result = { ...metadata, templates: templatesFromDisk(metadata, disk.templates) };
    cache.set(key, { signature, files: [...manifest], value: result });
    return result;
  }
  if (!sources.some(filename => fs.existsSync(filename) || dirty.has(filename))) {
    const value = options.dependenciesUncertain || modinfos.some(filename => dirty.has(filename))
      ? { ...metadata, templatesUncertain: true } : metadata;
    cache.set(key, { signature, files: [...manifest], value });
    if (previous && previous.value !== value) { options.changed?.(); }
    return value;
  }

  // Reading and parsing patch XML happens only after the cheap manifest has changed.
  manifest.clear();
  [...sources, ...modinfos].forEach(filename => manifest.add(absolute(filename)));
  const files = new Map<string, { text: string; modRoot: string }>();
  let unresolved = options.dependenciesUncertain ?? false;
  const collect = (filename: string, modRoot: string, seen = new Set<string>()) => {
    filename = absolute(filename);
    manifest.add(filename);
    if (seen.has(filename)) { return; }
    seen.add(filename);
    let text: string;
    try { text = dirty.get(filename)?.getText() ?? fs.readFileSync(filename, 'utf8'); }
    catch { return; } // A missing conditional Include is for the loader to evaluate.
    files.set(filename, { text, modRoot });
    try {
      const visit = (node: xmldoc.XmlElement) => {
        if (node.name === 'Include' && node.attr.File) {
          if (/[#$]/.test(node.attr.File)) { unresolved = true; }
          else { collect(node.attr.File.startsWith('/') ? path.join(modRoot, node.attr.File.slice(1))
            : path.resolve(path.dirname(filename), node.attr.File), modRoot, seen); }
        }
        for (const child of node.children) { if (child.type === 'element') { visit(child); } }
      };
      visit(new xmldoc.XmlDocument(text));
    } catch { /* Invalid inactive includes may be harmless; the native loader decides. */ }
  };
  sources.forEach((filename, index) => { if (fs.existsSync(filename) || dirty.has(filename)) { collect(filename, roots[index]); } });
  const edited = relevantDirty();
  if (edited.length > 1 || edited.some(filename => modinfos.includes(filename)
    || files.get(filename)?.modRoot !== absolute(options.modRoot))) { unresolved = true; }
  signature = fingerprint();
  if (unresolved) {
    const value = { ...metadata, templatesUncertain: true };
    cache.set(key, { signature, files: [...manifest], value });
    options.changed?.();
    return value;
  }

  let staging: string | undefined;
  let result: AssetMetadata;
  let retryAfter: number | undefined;
  try {
    original ??= await options.original();
    fs.mkdirSync(folder, { recursive: true });
    staging = fs.mkdtempSync(path.join(folder, '.patch-'));
    let main = path.join(options.modRoot, options.relativePath);
    if (!fs.existsSync(main) && !dirty.has(absolute(main))) {
      main = path.join(staging, 'templates.xml');
      fs.writeFileSync(main, '<ModOps/>');
    }
    const output = path.join(staging, 'templates-patched.xml');
    const editing = edited[0];
    const log = await runTool(options.external, 'annomod', [
      'patch', nativeGameArgument(options.version), '-o', output, '-m', options.modRoot, ...options.dependencies.flatMap(root => ['-p', root]),
      ...(editing ? ['-i', path.relative(options.modRoot, editing).replace(/\\/g, '/')] : []), ...gameTargetArguments(original), main
    ], { cwd: options.modRoot, encoding: 'utf8', includeStderr: true, timeout: 10000, maxBuffer: 10 * 1024 * 1024,
      ...(editing ? { input: files.get(editing)!.text } : {}) });
    if (/\[error\]/i.test(log) || !fs.existsSync(output)) { throw new Error('Template patch could not be evaluated.'); }
    const templates = templateMap(fs.readFileSync(output, 'utf8'));
    if (!templates.size) { throw new Error('Template patch produced no definitions.'); }
    for (const template of templates.values()) {
      const base = metadata.templates.get(template.name);
      if (!base || JSON.stringify(base.properties) !== JSON.stringify(template.properties)) { template.modded = true; }
      else { templates.set(template.name, base); }
    }
    result = { ...metadata, templates };
    if (!edited.length) {
      const temporary = `${cacheFile}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify({ formatVersion, signature, files: [...manifest], templates: [...templates] }));
        fs.renameSync(temporary, cacheFile);
      } catch { /* A read-only cache does not make a successfully evaluated view uncertain. */ }
      finally { try { fs.unlinkSync(temporary); } catch {} }
    }
  } catch {
    result = { ...metadata, templatesUncertain: true };
    retryAfter = Date.now() + 5000;
  } finally { if (staging) { fs.rmSync(staging, { recursive: true, force: true }); } }
  cache.set(key, { signature, files: [...manifest], value: result, retryAfter });
  options.changed?.();
  return result;
}
