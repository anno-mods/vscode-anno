import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as vscode from 'vscode';
import * as anno from '../anno';
import * as editor from '../editor';
import { getForDocument } from '../editor/modContext';
import * as rda from './rda';
import { anno1800Archives, anno117ConfigArchives, archiveSignature } from './rdaIndex';
import * as logger from '../utils/logger';
import { AssetMetadata } from './assetMetadataModel';
import { runGameDataJob } from './gameDataWorkerClient';
import { effectiveTemplateMetadata } from './modTemplateMetadata';
import { ModRegistry } from './modRegistry';

export * from './assetMetadataModel';

let storageFolder: string | undefined;
let externalFolder: string | undefined;
interface MetadataEntry {
  signature: string;
  promise: Promise<AssetMetadata | undefined>;
  failure?: string;
  retryAfter?: number;
  failures?: number;
}
const entries = new Map<string, MetadataEntry>();
let changed = new vscode.EventEmitter<vscode.TextDocument>();
export let onDidChangeMetadata = changed.event;

export function getAssetMetadataUnavailableReason(document: vscode.TextDocument): string | undefined {
  const version = getForDocument(document).version;
  const gamePath = editor.getGamePath({ version, filePath: document.uri.fsPath, uri: document.uri });
  const setting = version === anno.GameVersion.Anno8 ? 'anno.117.gamePath' : 'anno.rdaFolder';
  if (!gamePath?.trim()) { return `Configure ${setting} with your game installation, archive folder, or extracted game data.`; }
  const entry = entries.get(JSON.stringify([version, path.resolve(gamePath)]));
  if (entry && !entry.failure) { return undefined; }
  return entry?.failure ? `Check ${setting} and the game-data tools. ${entry.failure}`
    : `Check ${setting} and the game-data tools; the template definitions could not be loaded.`;
}

function sourcePaths(version: anno.GameVersion) {
  const base = version === anno.GameVersion.Anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
  return {
    templates: `${base}/templates.xml`,
    properties: `${base}/${version === anno.GameVersion.Anno8 ? 'properties-meta.xml' : 'properties-toolone.xml'}`,
    datasets: version === anno.GameVersion.Anno8 ? 'data/base/config/game/datasets.xml' : `${base}/datasets.xml`,
    defaults: `${base}/properties.xml`
  };
}

/** Cheap revision check: no content hashing, XML parsing or RDA extraction. */
export function metadataSourceSignature(gamePath: string, version: anno.GameVersion, extracted: boolean): string {
  const files = extracted ? Object.values(sourcePaths(version)).map(relative => path.join(gamePath, relative))
    : version === anno.GameVersion.Anno8
      ? anno117ConfigArchives(gamePath)
      : anno1800Archives(gamePath);
  return JSON.stringify([version, path.resolve(gamePath), extracted, files.map(filename => {
    try { return archiveSignature(filename); } catch { return [path.resolve(filename), 'missing']; }
  })]);
}

async function getVanillaAssetMetadata(document: vscode.TextDocument): Promise<AssetMetadata | undefined> {
  const version = getForDocument(document).version;
  if (version !== anno.GameVersion.Anno7 && version !== anno.GameVersion.Anno8) { return undefined; }
  const options = { version, filePath: document.uri.fsPath, uri: document.uri };
  const gamePath = editor.getGamePath(options);
  if (!gamePath?.trim()) { return undefined; }
  const key = JSON.stringify([version, path.resolve(gamePath)]);
  let signature: string;
  try { signature = metadataSourceSignature(gamePath, version, editor.isGamePathExtracted(options)); }
  catch { return undefined; }
  const previous = entries.get(key);
  if (previous?.signature === signature && (!previous.retryAfter || Date.now() < previous.retryAfter)) { return previous.promise; }
  const entry: MetadataEntry = { signature, promise: Promise.resolve(undefined) };
  entries.set(key, entry);
  const promise = (async () => {
    try {
      const cacheKey = createHash('sha256').update(key).digest('hex');
      const cacheFile = storageFolder ? path.join(storageFolder, `${cacheKey}.json`) : undefined;
      let metadata: AssetMetadata | undefined;
      if (cacheFile) {
        try { metadata = await runGameDataJob<AssetMetadata>({ type: 'metadata', signature, cacheFile }); }
        catch { /* Resolve and parse source files only when the snapshot needs rebuilding. */ }
      }
      if (!metadata) {
        const paths = sourcePaths(version);
        const files = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, relative]) =>
          [key, await rda.getAsync(relative, version, document.uri.fsPath)]))) as { templates: string; properties: string; datasets: string; defaults: string };
        metadata = await runGameDataJob<AssetMetadata>({ type: 'metadata', signature, files, cacheFile });
      }
      if (!metadata.templates.size || !metadata.properties.size) { throw new Error('Game metadata contains no template or property definitions.'); }
      if (entries.get(key) === entry) { changed.fire(document); }
      return metadata;
    } catch (error: any) {
      const failure = typeof error?.message === 'string' ? error.message : String(error);
      if (previous?.signature !== signature || previous.failure !== failure) {
        logger.warn(`Cannot load ${anno.gameVersionName(version)} template metadata: ${failure}`);
      }
      // Tools can recover without archive changes. Retry on demand with bounded
      // backoff, avoiding extraction attempts on every keypress during a failure.
      entry.failure = failure;
      entry.failures = previous?.signature === signature ? (previous.failures ?? 0) + 1 : 1;
      entry.retryAfter = Date.now() + Math.min(30000, 5000 * Math.pow(2, entry.failures - 1));
      return undefined;
    }
  })();
  entry.promise = promise;
  return promise;
}

export async function getAssetMetadata(document: vscode.TextDocument): Promise<AssetMetadata | undefined> {
  const metadata = await getVanillaAssetMetadata(document);
  if (!metadata || !storageFolder || !externalFolder) { return metadata; }
  const context = getForDocument(document);
  const mod = context.modinfo;
  if (!mod?.path) { return metadata; }
  ModRegistry.use(editor.getModsFolder({ version: context.version, filePath: document.uri.fsPath }));
  const required = mod.getRequiredLoadAfter();
  const dependencies = required.map(id => ModRegistry.get(id)).filter((value): value is anno.ModInfo => !!value);
  const relativePath = sourcePaths(context.version).templates;
  const unorderedTemplates = mod.getAllDependencies().filter(id => !required.includes(id)).some(id => {
    const dependency = ModRegistry.get(id);
    return !!dependency && fs.existsSync(path.join(dependency.path, relativePath));
  });
  return effectiveTemplateMetadata(metadata, { modRoot: mod.path, dependencies: dependencies.map(dependency => dependency.path),
    dependenciesUncertain: unorderedTemplates || required.some(id => !ModRegistry.get(id)), version: context.version, relativePath,
    sourceSignature: metadataSourceSignature(editor.getGamePath({ version: context.version, filePath: document.uri.fsPath }) ?? '',
      context.version, editor.isGamePathExtracted({ version: context.version, filePath: document.uri.fsPath })),
    original: () => rda.getAsync(relativePath, context.version, document.uri.fsPath), external: externalFolder,
    storage: storageFolder, documents: vscode.workspace.textDocuments, changed: () => changed.fire(document) });
}

export function activate(context: vscode.ExtensionContext): void {
  entries.clear();
  changed.dispose();
  changed = new vscode.EventEmitter<vscode.TextDocument>();
  onDidChangeMetadata = changed.event;
  storageFolder = path.join(context.globalStorageUri.fsPath, 'asset-metadata');
  externalFolder = typeof context.asAbsolutePath === 'function' ? context.asAbsolutePath('external') : undefined;
  // Check configured sources even when no XML editor is open. Parsing remains
  // lazy; first use validates the disk snapshot against this source revision.
  const checkSources = () => {
    const scopes = vscode.workspace.workspaceFolders?.map(folder => folder.uri) ?? [undefined];
    for (const uri of scopes) {
      const config = vscode.workspace.getConfiguration('anno', uri);
      for (const [setting, version] of [['117.gamePath', anno.GameVersion.Anno8], ['rdaFolder', anno.GameVersion.Anno7]] as const) {
        const gamePath = config.get<string>(setting);
        if (!gamePath) { continue; }
        try { metadataSourceSignature(gamePath, version, editor.isGamePathExtracted({ uri, version })); }
        catch { /* Missing installations are reported only when metadata is used. */ }
      }
    }
  };
  checkSources();
  const warm = (document: vscode.TextDocument) => {
    if (document.uri.scheme === 'file' && (document.languageId === 'anno-xml' || /(?:assets[^/\\]*|[^/\\]*\.include)\.xml$/i.test(document.fileName))) {
      void getAssetMetadata(document);
    }
  };
  for (const document of vscode.workspace.textDocuments) { warm(document); }
  context.subscriptions.push(changed, vscode.workspace.onDidOpenTextDocument(warm), vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('anno.117.gamePath') || event.affectsConfiguration('anno.rdaFolder')) {
      entries.clear();
      checkSources();
      for (const document of vscode.workspace.textDocuments) { warm(document); }
    }
  }));
}
