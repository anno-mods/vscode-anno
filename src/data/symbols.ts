import * as fs from 'fs';
import { glob } from 'glob';
import * as path from 'path';
import { createHash } from 'crypto';
import * as rda from './rda';
import * as anno from '../anno';
import * as editor from '../editor';
import * as modContext from '../editor/modContext';
import { AssetsDocument, ASSETS_FILENAME_PATTERN_STRICT, IAsset } from '../anno/xml';
import { parseAssetPatchTargets, parseAssetSymbols, readAssetSymbols } from './symbolIndex';
import * as logger from '../utils/logger';

type GuidCache = Map<string, IAsset>;
interface Contribution {
  mod: anno.ModInfo;
  disk: IAsset[];
  overlay?: IAsset[];
  signature?: string;
  diskPatches?: string[];
  overlayPatches?: string[];
}
interface Registry {
  version: anno.GameVersion;
  source: string;
  sourceFilePath?: string;
  vanilla: GuidCache;
  loaded: boolean;
  files: Map<string, Contribution>;
  folders: Map<string, anno.ModInfo>;
  contexts: Map<string, string[]>;
  view?: GuidCache;
  viewKey?: string;
}
const normalized = (filename: string) => path.resolve(filename);
const within = (filename: string, folder: string) => {
  const relative = path.relative(folder, filename);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
};
const signature = (filename: string) => {
  const stat = fs.statSync(filename);
  return JSON.stringify([filename, stat.size, stat.mtimeMs, stat.ctimeMs]);
};

export namespace SymbolRegistry {
  const registries = new Map<string, Registry>();
  let storagePath: string | undefined;
  const changedListeners = new Set<() => void>();
  export function onDidChangeSymbols(listener: () => void): { dispose(): void } {
    changedListeners.add(listener);
    return { dispose() { changedListeners.delete(listener); } };
  }

  export function init(_generatedPath: string, persistentStoragePath?: string) {
    storagePath = persistentStoragePath;
  }

  function registry(version?: anno.GameVersion, sourceFilePath?: string): Registry {
    version = version || modContext.getVersion() || anno.GameVersion.Anno7;
    sourceFilePath ??= modContext.get().document?.fileName;
    const source = editor.getGamePath({ filePath: sourceFilePath, version }) ?? '';
    const key = JSON.stringify([version, source ? normalized(source) : '']);
    let result = registries.get(key);
    if (!result) {
      result = { version, source, sourceFilePath, vanilla: new Map(), loaded: false,
        files: new Map(), folders: new Map(), contexts: new Map() };
      registries.set(key, result);
    }
    if (sourceFilePath) { result.sourceFilePath = sourceFilePath; }
    return result;
  }

  function invalidate(result: Registry) { result.view = undefined; result.viewKey = undefined; for (const listener of changedListeners) { listener(); } }

  export function resetVanilla() {
    for (const result of registries.values()) { result.loaded = false; result.vanilla.clear(); invalidate(result); }
  }

  function useVanilla(result: Registry) {
    if (result.loaded || !result.source || !editor.hasGamePath({ filePath: result.sourceFilePath, version: result.version })) { return; }
    try {
      const filename = rda.getAssetsXml(result.version, result.sourceFilePath);
      if (!filename || !fs.existsSync(filename)) { return; }
      const revision = JSON.stringify([4, result.version, signature(filename)]);
      const cacheFile = storagePath ? path.join(storagePath, 'symbols', createHash('sha256')
        .update(JSON.stringify([result.version, normalized(result.source)])).digest('hex') + '.json') : undefined;
      let assets: IAsset[] | undefined;
      if (cacheFile) {
        try {
          const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
          if (cached.revision === revision && Array.isArray(cached.assets) && cached.assets.every((asset: IAsset) =>
            !!asset && typeof asset.guid === 'string' && ['name', 'template', 'baseAsset', 'english'].every(key =>
              (asset as any)[key] === undefined || typeof (asset as any)[key] === 'string')
            && ['properties', 'poolTargets'].every(key => (asset as any)[key] === undefined || Array.isArray((asset as any)[key])
              && (asset as any)[key].every((value: unknown) => typeof value === 'string')))) { assets = cached.assets; }
        } catch { /* A missing or invalid index is rebuilt from the game. */ }
      }
      if (!assets) {
        assets = readAssetSymbols(filename);
        if (cacheFile) {
          const temporary = cacheFile + '.' + process.pid + '.tmp';
          try {
            fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
            fs.writeFileSync(temporary, JSON.stringify({ revision, assets }));
            fs.renameSync(temporary, cacheFile);
          } catch { /* Read-only cache storage must not disable editing. */ }
          finally { try { fs.unlinkSync(temporary); } catch {} }
        }
      }
      const propertyLists = new Map<string, string[]>();
      for (const asset of assets) {
        if (asset.properties) {
          const key = asset.properties.join(';');
          const known = propertyLists.get(key);
          if (known) { asset.properties = known; } else { propertyLists.set(key, asset.properties); }
        }
      }
      result.vanilla = new Map(assets.map(asset => [asset.guid, asset]));
      result.loaded = true;
      invalidate(result);
    } catch (error) { logger.warn(`Cannot read ${anno.gameVersionName(result.version)} asset symbols: ${error}`); }
  }

  /** Limit a document's symbols to its dependencies and own mod, with its own mod taking precedence. */
  export function setModContext(mod: anno.ModInfo, dependencies: anno.ModInfo[], sourceFilePath: string) {
    const result = registry(mod.game, sourceFilePath);
    const root = normalized(mod.path);
    const order = [...dependencies.map(dependency => normalized(dependency.path)), root];
    if (JSON.stringify(result.contexts.get(root)) !== JSON.stringify(order)) { result.contexts.set(root, order); invalidate(result); }
  }

  export function all(version?: anno.GameVersion, sourceFilePath?: string): GuidCache {
    const result = registry(version, sourceFilePath);
    useVanilla(result);
    const filename = sourceFilePath ? normalized(sourceFilePath) : undefined;
    const owner = filename ? [...result.folders.keys()].filter(folder => within(filename, folder)).sort((a, b) => b.length - a.length)[0] : undefined;
    const viewKey = JSON.stringify([owner, filename]);
    if (result.view && result.viewKey === viewKey) { return result.view; }
    const view = new Map<string, IAsset>();
    for (const [guid, asset] of result.vanilla) { view.set(guid, asset.baseAsset && !asset.template ? { ...asset } : asset); }
    const patched = new Set<string>();
    const order = owner ? result.contexts.get(owner) ?? [owner] : [...result.folders.keys()];
    for (const folder of order) {
      const contributions = [...result.files].filter(([, contribution]) => normalized(contribution.mod.path) === folder)
        .sort(([left], [right]) => left.localeCompare(right));
      if (filename) { contributions.sort(([left], [right]) => Number(left === filename) - Number(right === filename)); }
      for (const [, contribution] of contributions) {
        for (const guid of contribution.overlayPatches ?? contribution.diskPatches ?? []) { patched.add(guid); }
        for (const asset of contribution.overlay ?? contribution.disk) { view.set(asset.guid, { ...asset, modName: contribution.mod.id }); }
      }
    }
    for (const guid of patched) { const asset = view.get(guid); if (asset) { view.set(guid, { ...asset, capabilitiesUncertain: true }); } }
    result.view = view;
    result.viewKey = viewKey;
    return view;
  }

  export function resolve(guid: string, version?: anno.GameVersion, sourceFilePath?: string): IAsset | undefined {
    const view = all(version, sourceFilePath);
    const resolveInView = (key: string, seen: Set<string>): IAsset | undefined => {
      const asset = view.get(key);
      if (!asset || seen.has(key)) { return asset; }
      seen.add(key);
      if (!asset.template && asset.baseAsset) { asset.template = resolveInView(asset.baseAsset, seen)?.template; }
      return asset;
    };
    return resolveInView(guid, new Set());
  }

  export function resolveTemplate(symbol: IAsset, version?: anno.GameVersion, sourceFilePath?: string) {
    if (!symbol.template && symbol.baseAsset) { symbol.template = resolve(symbol.baseAsset, version, sourceFilePath)?.template; }
  }

  function contributionAssets(document: AssetsDocument, text: string): IAsset[] {
    const assets = new Map(Object.values(document.assets).map(asset => [asset.guid, asset]));
    for (const asset of parseAssetSymbols(text)) { assets.set(asset.guid, { ...assets.get(asset.guid), ...asset }); }
    return [...assets.values()];
  }

  function readDisk(result: Registry, mod: anno.ModInfo, filename: string) {
    const previous = result.files.get(filename);
    let revision: string;
    try { revision = signature(filename); }
    catch {
      if (previous) { result.files.delete(filename); invalidate(result); }
      return;
    }
    if (previous?.signature === revision) { return; }
    try {
      const text = fs.readFileSync(filename, 'utf8');
      const document = AssetsDocument.from(text, mod.game, filename, true);
      if (!document) { return; }
      result.files.set(filename, { mod, disk: contributionAssets(document, text), overlay: previous?.overlay, overlayPatches: previous?.overlayPatches, diskPatches: parseAssetPatchTargets(text), signature: revision });
      invalidate(result);
    } catch (error) { logger.warn(`Cannot read asset symbols in ${filename}: ${error}`); }
  }

  export function scanFolder(mod: anno.ModInfo, _exceptFilePath?: string, sourceFilePath?: string) {
    const result = registry(mod.game, sourceFilePath ?? _exceptFilePath);
    const root = normalized(mod.path);
    if (result.folders.has(root)) { return; }
    result.folders.set(root, mod);
    try {
      for (const filename of glob.sync(ASSETS_FILENAME_PATTERN_STRICT, { cwd: root, nodir: true, absolute: true, silent: true, strict: false })) {
        readDisk(result, mod, normalized(filename));
      }
    } catch (error) { result.folders.delete(root); logger.warn(`Cannot scan asset symbols in ${root}: ${error}`); }
  }

  /** Replace this file's unsaved contribution; incomplete buffers retain the last valid contribution. */
  export function scanText(mod: anno.ModInfo, text: string, filePath: string, sourceFilePath?: string) {
    const result = registry(mod.game, sourceFilePath ?? filePath);
    const filename = normalized(filePath);
    const root = normalized(mod.path ?? path.dirname(filename));
    result.folders.set(root, mod);
    const document = AssetsDocument.from(text, mod.game, filePath, true);
    if (!document) { return; }
    if (!result.files.has(filename)) { readDisk(result, mod, filename); }
    const previous = result.files.get(filename);
    let assets: IAsset[];
    try { assets = contributionAssets(document, text); } catch { return; }
    const overlayPatches = parseAssetPatchTargets(text);
    const sameSymbols = JSON.stringify(previous?.overlay ?? previous?.disk ?? []) === JSON.stringify(assets)
      && JSON.stringify(previous?.overlayPatches ?? previous?.diskPatches ?? []) === JSON.stringify(overlayPatches);
    result.files.set(filename, { mod, disk: previous?.disk ?? [], signature: previous?.signature, overlay: assets, diskPatches: previous?.diskPatches, overlayPatches });
    // Editing an ordinary scalar must not rebuild the full game view/index.
    if (!sameSymbols) { invalidate(result); }
  }

  /** Refresh a disk file in every source scope that has registered its mod. Dirty overlays retain priority. */
  export function refreshFile(filePath: string) {
    const filename = normalized(filePath);
    for (const result of registries.values()) {
      const mod = [...result.folders.entries()].find(([folder]) => within(filename, folder))?.[1];
      if (mod) { readDisk(result, mod, filename); }
    }
  }

  export function removeFile(filePath: string) {
    const filename = normalized(filePath);
    for (const result of registries.values()) {
      for (const file of [...result.files.keys()]) { if (within(file, filename)) { result.files.delete(file); invalidate(result); } }
    }
  }

  /** A changed mod manifest can change game/dependencies and must rebuild its file scopes. */
  export function invalidateMod(modRoot: string) {
    const root = normalized(modRoot);
    for (const result of registries.values()) {
      for (const filename of [...result.files.keys()]) { if (within(filename, root)) { result.files.delete(filename); } }
      for (const folder of [...result.folders.keys()]) { if (within(folder, root)) { result.folders.delete(folder); result.contexts.delete(folder); } }
      invalidate(result);
    }
  }

  /** Discard the buffer overlay and reload the saved definition, or remove an actually deleted file. */
  export function closeFile(filePath: string) {
    const filename = normalized(filePath);
    for (const result of registries.values()) {
      const contribution = result.files.get(filename);
      if (!contribution) { continue; }
      contribution.overlay = undefined;
      contribution.overlayPatches = undefined;
      contribution.signature = undefined;
      readDisk(result, contribution.mod, filename);
      invalidate(result);
    }
  }
}
