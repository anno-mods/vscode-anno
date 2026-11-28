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
import { AssetMetadata, parseAssetMetadata } from './assetMetadataModel';
import { loadMetadataCache } from './assetMetadataCache';

export * from './assetMetadataModel';

let storageFolder: string | undefined;
const entries = new Map<string, { signature: string; promise: Promise<AssetMetadata | undefined> }>();
let changed = new vscode.EventEmitter<vscode.TextDocument>();
export let onDidChangeMetadata = changed.event;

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

export async function getAssetMetadata(document: vscode.TextDocument): Promise<AssetMetadata | undefined> {
  const version = getForDocument(document).version;
  if (version !== anno.GameVersion.Anno7 && version !== anno.GameVersion.Anno8) { return undefined; }
  const options = { version, filePath: document.uri.fsPath, uri: document.uri };
  const gamePath = editor.getGamePath(options);
  if (!gamePath) { return undefined; }
  const key = JSON.stringify([version, path.resolve(gamePath)]);
  let signature: string;
  try { signature = metadataSourceSignature(gamePath, version, editor.isGamePathExtracted(options)); }
  catch { return undefined; }
  const previous = entries.get(key);
  if (previous?.signature === signature) { return previous.promise; }
  const entry: { signature: string; promise: Promise<AssetMetadata | undefined> } = { signature, promise: Promise.resolve(undefined) };
  entries.set(key, entry);
  const promise = (async () => {
    try {
      const load = async () => {
        const paths = sourcePaths(version);
        const read = async (relative: string, required: boolean) => {
          const filename = rda.get(relative, version, document.uri.fsPath);
          try { return await fs.promises.readFile(filename, 'utf8'); }
          catch (error) { if (required) { throw error; } return undefined; }
        };
        const [templates, properties, datasets, defaults] = await Promise.all([
          read(paths.templates, true), read(paths.properties, true), read(paths.datasets, true), read(paths.defaults, false)
        ]);
        const metadata = parseAssetMetadata({ templates: templates!, properties: properties!, datasets, defaults });
        if (!metadata.templates.size || !metadata.properties.size) { throw new Error('Game metadata contains no template or property definitions.'); }
        return metadata;
      };
      const cacheKey = createHash('sha256').update(key).digest('hex');
      const metadata = storageFolder ? await loadMetadataCache(path.join(storageFolder, `${cacheKey}.json`), signature, load) : await load();
      if (entries.get(key) === entry) { changed.fire(document); }
      return metadata;
    } catch (error: any) {
      logger.warn(`Cannot load ${anno.gameVersionName(version)} template metadata: ${error.message}`);
      // A tool may become available without the game archives changing. Failed
      // attempts must not poison the source cache for the rest of this session.
      if (entries.get(key) === entry) { entries.delete(key); }
      return undefined;
    }
  })();
  entry.promise = promise;
  return promise;
}

export function activate(context: vscode.ExtensionContext): void {
  entries.clear();
  changed.dispose();
  changed = new vscode.EventEmitter<vscode.TextDocument>();
  onDidChangeMetadata = changed.event;
  storageFolder = path.join(context.globalStorageUri.fsPath, 'asset-metadata');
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
