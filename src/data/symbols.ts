import * as fs from 'fs';
import { glob } from 'glob';
import * as path from 'path';
import * as rda from './rda';
import * as anno from '../anno';
import * as editor from '../editor';
import * as modContext from '../editor/modContext';
import { AssetsDocument, ASSETS_FILENAME_PATTERN_STRICT, IAsset } from '../anno/xml';
import { parseAssetPatchTargets, parseAssetSymbols } from './symbolIndex';
import * as logger from '../utils/logger';
import { errorMessage } from '../utils/errors';
import { isScanExcluded, WORKSPACE_SCAN_GLOB } from './workspaceScan';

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
  generation?: number;
  sourceRevision?: string;
  loading?: Promise<void>;
  retryAfter?: number;
  failure?: string;
  files: Map<string, Contribution>;
  folders: Map<string, anno.ModInfo>;
  scanned: Set<string>;
  ignores: Map<string, readonly string[]>;
  scans: Map<string, Promise<void>>;
  contexts: Map<string, string[]>;
  /** At most three recently used scopes; ordinary files in one mod share a scope. */
  views: Map<string, GuidCache>;
  priorityFiles?: Set<string>;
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
  const changedListeners = new Set<() => void>();
  export function onDidChangeSymbols(listener: () => void): { dispose(): void } {
    changedListeners.add(listener);
    return { dispose() { changedListeners.delete(listener); } };
  }

  function registry(version?: anno.GameVersion, sourceFilePath?: string): Registry {
    version = version || modContext.getVersion() || anno.GameVersion.Anno7;
    sourceFilePath ??= modContext.get().document?.fileName;
    const source = editor.getGamePath({ filePath: sourceFilePath, version }) ?? '';
    const key = JSON.stringify([version, source ? normalized(source) : '']);
    let result = registries.get(key);
    if (!result) {
      result = { version, source, sourceFilePath, vanilla: new Map(), loaded: false,
        files: new Map(), folders: new Map(), scanned: new Set(), ignores: new Map(), scans: new Map(), contexts: new Map(), views: new Map() };
      registries.set(key, result);
    }
    if (sourceFilePath) { result.sourceFilePath = sourceFilePath; }
    return result;
  }

  function invalidate(result: Registry) { result.views.clear(); result.priorityFiles = undefined; for (const listener of changedListeners) { listener(); } }

  export function resetVanilla() {
    for (const result of registries.values()) { result.loaded = false; result.generation = (result.generation ?? 0) + 1; result.loading = undefined; result.retryAfter = undefined; result.failure = undefined; result.vanilla.clear(); invalidate(result); }
  }

  /** A missing symbol is authoritative only after this game source loaded successfully. */
  export function isVanillaLoaded(version?: anno.GameVersion, sourceFilePath?: string): boolean {
    return registry(version, sourceFilePath).loaded;
  }

  /** Shared background indexing; cancelling one request does not cancel other consumers. */
  export async function ensureLoaded(version?: anno.GameVersion, sourceFilePath?: string,
    token?: { isCancellationRequested: boolean; onCancellationRequested?(listener: () => void): { dispose(): void } }): Promise<void> {
    if (token?.isCancellationRequested) { return; }
    const result = registry(version, sourceFilePath);
    if (!result.source || !editor.hasGamePath({ filePath: result.sourceFilePath, version: result.version })) { return; }
    let revision: string;
    try { revision = rda.sourceRevision(result.version, result.sourceFilePath); } catch { return; }
    if (result.sourceRevision !== undefined && result.sourceRevision !== revision) {
      result.loaded = false; result.generation = (result.generation ?? 0) + 1; result.loading = undefined; result.retryAfter = undefined;
      result.failure = undefined;
      invalidate(result);
    }
    result.sourceRevision = revision;
    if (result.loaded || !result.source || !editor.hasGamePath({ filePath: result.sourceFilePath, version: result.version })
      || (result.retryAfter ?? 0) > Date.now()) { return; }
    if (!result.loading) {
      const generation = result.generation ?? 0;
      const pending = (async () => {
        try {
          const database = await rda.getDatabaseAsync(result.version, result.sourceFilePath);
          if (!database) { throw new Error('Game database is unavailable.'); }
          const assets = database.assets;
          const vanilla = new Map<string, IAsset>();
          for (let start = 0; start < assets.length; start += 2000) {
            if ((result.generation ?? 0) !== generation) { return; }
            for (const asset of assets.slice(start, start + 2000)) { vanilla.set(asset.guid, asset); }
            if (start + 2000 < assets.length) { await new Promise<void>(resolve => setImmediate(resolve)); }
          }
          if ((result.generation ?? 0) !== generation) { return; }
          result.vanilla = vanilla; result.loaded = true; result.retryAfter = undefined; result.failure = undefined; invalidate(result);
        } catch (error) {
          if ((result.generation ?? 0) === generation) {
            result.retryAfter = Date.now() + 5000;
            const failure = errorMessage(error);
            if (result.failure !== failure) { logger.warn(`Cannot read ${anno.gameVersionName(result.version)} asset symbols: ${failure}`); }
            result.failure = failure;
          }
        }
      })();
      result.loading = pending;
      void pending.finally(() => { if (result.loading === pending) { result.loading = undefined; } });
    }
    const loading = result.loading;
    if (!token?.onCancellationRequested) { await loading; return; }
    let subscription: { dispose(): void } | undefined;
    try { await Promise.race([loading, new Promise<void>(resolve => { subscription = token.onCancellationRequested!(() => resolve()); if (token.isCancellationRequested) { resolve(); } })]); }
    finally { subscription?.dispose(); }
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
    if (!result.loaded && !result.loading) { void ensureLoaded(version, sourceFilePath); }
    const filename = sourceFilePath ? normalized(sourceFilePath) : undefined;
    const owner = filename ? [...result.folders.keys()].filter(folder => within(filename, folder)).sort((a, b) => b.length - a.length)[0] : undefined;
    if (!result.priorityFiles) {
      result.priorityFiles = new Set();
      const definitions = new Map<string, string>();
      for (const [file, contribution] of result.files) {
        const folder = normalized(contribution.mod.path);
        for (const asset of contribution.overlay ?? contribution.disk) {
          const key = JSON.stringify([folder, asset.guid]);
          const previous = definitions.get(key);
          if (previous && previous !== file) { result.priorityFiles.add(previous); result.priorityFiles.add(file); }
          else { definitions.set(key, file); }
        }
      }
    }
    // Active-file precedence matters only when files in the same mod redefine
    // a GUID. Most documents can share the same map and filtering index.
    const viewKey = JSON.stringify([owner, filename && result.priorityFiles.has(filename) ? filename : undefined]);
    const cached = result.views.get(viewKey);
    if (cached) { result.views.delete(viewKey); result.views.set(viewKey, cached); return cached; }
    const view = new Map<string, IAsset>();
    for (const [guid, asset] of result.vanilla) { view.set(guid, asset.baseAsset && !asset.template && !asset.templateResolved ? { ...asset } : asset); }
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
    if (result.views.size >= 3) { result.views.delete(result.views.keys().next().value!); }
    result.views.set(viewKey, view);
    return view;
  }

  export function resolve(guid: string, version?: anno.GameVersion, sourceFilePath?: string): IAsset | undefined {
    const view = all(version, sourceFilePath);
    const resolveInView = (key: string, seen: Set<string>): IAsset | undefined => {
      const asset = view.get(key);
      if (!asset || seen.has(key)) { return asset; }
      seen.add(key);
      if (!asset.templateResolved && !asset.template && asset.baseAsset) { asset.template = resolveInView(asset.baseAsset, seen)?.template; }
      return asset;
    };
    return resolveInView(guid, new Set());
  }

  export function resolveTemplate(symbol: IAsset, version?: anno.GameVersion, sourceFilePath?: string) {
    if (!symbol.templateResolved && !symbol.template && symbol.baseAsset) { symbol.template = resolve(symbol.baseAsset, version, sourceFilePath)?.template; }
  }

  function contributionAssets(document: AssetsDocument, text: string): IAsset[] {
    const assets = new Map(Object.values(document.assets).map(asset => [asset.guid, asset]));
    for (const asset of parseAssetSymbols(text)) { assets.set(asset.guid, { ...assets.get(asset.guid), ...asset }); }
    return [...assets.values()];
  }

  function readDisk(result: Registry, mod: anno.ModInfo, filename: string) {
    const previous = result.files.get(filename);
    const ignore = result.ignores.get(normalized(mod.path)) ?? [];
    if (!previous?.overlay && isScanExcluded(path.relative(mod.path, filename), ignore)) {
      if (previous) { result.files.delete(filename); invalidate(result); }
      return;
    }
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
    if (result.scanned.has(root)) { return; }
    result.folders.set(root, mod);
    try {
      for (const filename of glob.sync(ASSETS_FILENAME_PATTERN_STRICT, { cwd: root, nodir: true, absolute: false, silent: true, strict: false, ignore: WORKSPACE_SCAN_GLOB })) {
        readDisk(result, mod, path.resolve(root, filename));
      }
      result.scanned.add(root);
    } catch (error) { result.folders.delete(root); logger.warn(`Cannot scan asset symbols in ${root}: ${error}`); }
  }

  /** Discover files asynchronously and yield between parsing individual patches.
   * `ignore` holds extra globs relative to the mod root, such as `anno.scanExclude` entries below it. */
  export async function scanFolderAsync(mod: anno.ModInfo, _exceptFilePath?: string, sourceFilePath?: string,
    ignore: readonly string[] = []): Promise<void> {
    const result = registry(mod.game, sourceFilePath ?? _exceptFilePath), root = normalized(mod.path);
    if (result.scanned.has(root)) { return; }
    const previous = result.scans.get(root);
    if (previous) { return previous; }
    result.folders.set(root, mod);
    result.ignores.set(root, ignore);
    let scan!: Promise<void>;
    scan = (async () => {
      try {
        const files = await new Promise<string[]>((resolve, reject) => glob(ASSETS_FILENAME_PATTERN_STRICT,
          { cwd: root, nodir: true, absolute: false, strict: false, ignore: [WORKSPACE_SCAN_GLOB, ...ignore] },
          (error, files) => error ? reject(error) : resolve(files)));
        for (const filename of files) {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (result.scans.get(root) !== scan) { return; }
          readDisk(result, mod, path.resolve(root, filename));
        }
        if (result.scans.get(root) === scan) { result.scanned.add(root); }
      } catch (error) { logger.warn(`Cannot scan asset symbols in ${root}: ${error}`); }
    })();
    result.scans.set(root, scan);
    try { await scan; } finally { if (result.scans.get(root) === scan) { result.scans.delete(root); } }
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
      for (const folder of [...result.folders.keys()]) {
        if (within(folder, root)) { result.folders.delete(folder); result.ignores.delete(folder); result.scanned.delete(folder); result.scans.delete(folder); result.contexts.delete(folder); }
      }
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
