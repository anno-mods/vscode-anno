import * as fs from 'fs';
import * as path from 'path';

import { GameVersion, ModInfo, searchModPath } from '../anno';
import * as logger from '../utils/logger';
import { isScanExcluded, scanExcludeIgnores, skipWorkspaceDirectory } from './workspaceScan';

const isManifest = (name: string) => name === 'modinfo.json' || name === 'modinfo.jsonc';
const compareEntries = (a: fs.Dirent, b: fs.Dirent) => Number(isManifest(b.name)) - Number(isManifest(a.name)) || a.name.localeCompare(b.name);

export namespace ModRegistry {
  const mods_ = new Map<string, ModInfo>();
  const modKey = (id: string, game?: GameVersion) => JSON.stringify([game, id]);
  let folders_: Set<string> = new Set<string>();
  const warnedFolders_ = new Set<string>();
  const candidates_ = new Map<string, { mod: ModInfo; priority: number }>();
  let priority_ = 0;
  const pending_ = new Map<string, Promise<void>>();
  let revision_ = 0;
  const refreshed_ = new Map<string, number>();
  const manifests_ = new Map<string, string>();
  const workspaces_ = new Set<string>();
  const dirty_ = new Set<string>();
  const discoveredRoots_ = new Map<string, Set<string>>();
  const workspaceExcludes_ = new Map<string, readonly string[]>();

  function workspaceMod(root: string) {
    return [...workspaces_].some(workspace => {
      const relative = path.relative(workspace, root);
      const parts = relative ? relative.split(path.sep) : [];
      return !path.isAbsolute(relative)
        && parts.every(part => part !== '..' && !skipWorkspaceDirectory(part));
    });
  }

  function manifestSignature(root: string) {
    return JSON.stringify(['modinfo.json', 'modinfo.jsonc'].map(name => {
      try { return fs.readFileSync(path.join(root, name), 'utf8'); }
      catch (error: any) { return { error: error.code }; }
    }));
  }

  function rootOf(folder: string) {
    try { return fs.realpathSync(folder); } catch { return path.resolve(folder); }
  }

  /** Apply workspace exclusions to every discovery consumer, including separately opened mods. */
  export function setWorkspaceScanExcludes(folder: string, patterns: readonly string[] | undefined) {
    const root = rootOf(folder), previous = workspaceExcludes_.get(root);
    if (JSON.stringify(previous) === JSON.stringify(patterns)) { return; }
    if (patterns) { workspaceExcludes_.set(root, [...patterns]); } else { workspaceExcludes_.delete(root); }
    invalidateDiscovery(root);
  }

  function discoveryIgnores(folder: string): string[] {
    // The most specific workspace owns patterns for nested workspace folders.
    const workspaces = [...workspaceExcludes_].sort(([a], [b]) => b.length - a.length);
    for (const [workspace, patterns] of workspaces) {
      const relative = path.relative(workspace, folder);
      if (relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
        return relative === '' ? [...patterns] : scanExcludeIgnores(relative, patterns);
      }
    }
    return [];
  }

  function select(id: string, game?: GameVersion) {
    let selected: { mod: ModInfo; priority: number } | undefined;
    for (const candidate of candidates_.values()) {
      if (candidate.mod.id !== id || candidate.mod.game !== game) { continue; }
      if (!selected || candidate.mod.version.isGreaterThan(selected.mod.version)
        || candidate.mod.version.isEqualTo(selected.mod.version) && candidate.priority > selected.priority) { selected = candidate; }
    }
    const key = modKey(id, game);
    if (selected) { mods_.set(key, selected.mod); } else { mods_.delete(key); }
  }

  function register(mod: ModInfo, prioritize = false) {
    const root = rootOf(mod.path), previous = candidates_.get(root);
    // Discovery must not acknowledge edits before the watcher can invalidate
    // existing editor scopes. Seed the snapshot once, including for open documents.
    if (!manifests_.has(root)) { manifests_.set(root, manifestSignature(root)); }
    candidates_.set(root, { mod, priority: prioritize ? ++priority_ : previous?.priority ?? 0 });
    if (previous && (previous.mod.id !== mod.id || previous.mod.game !== mod.game)) { select(previous.mod.id, previous.mod.game); }
    select(mod.id, mod.game);
  }

  /** Only a successful, current scan can retire roots; absence must be confirmed on disk. */
  function finishDiscovery(folder: string, discovered: Set<string>, complete: boolean, revision: number) {
    if (!complete || dirty_.has(folder)) {
      discoveredRoots_.set(folder, new Set([...(discoveredRoots_.get(folder) ?? []), ...discovered]));
      return;
    }
    for (const [root, candidate] of candidates_) {
      const relative = path.relative(folder, root);
      if (discovered.has(root) || (refreshed_.get(root) ?? 0) > revision
        || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) { continue; }
      let missing = true;
      for (const name of ['modinfo.json', 'modinfo.jsonc']) {
        try { fs.statSync(path.join(root, name)); missing = false; break; }
        catch (error: any) {
          if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') { missing = false; break; }
        }
      }
      if (!missing) { continue; }
      candidates_.delete(root);
      manifests_.delete(root);
      refreshed_.set(root, ++revision_);
      for (const roots of discoveredRoots_.values()) { roots.delete(root); }
      select(candidate.mod.id, candidate.mod.game);
    }
    discoveredRoots_.set(folder, discovered);
  }

  /** Refresh one physical manifest without replacing a higher-priority copy elsewhere. */
  export function refreshMod(folder: string) {
    const root = rootOf(folder), signature = manifestSignature(root);
    if (manifests_.get(root) === signature) { return false; }
    manifests_.set(root, signature);
    refreshed_.set(root, ++revision_);
    const previous = candidates_.get(root);
    let mod: ModInfo | undefined;
    try { mod = ModInfo.read(root, true); } catch { /* Deleted/temporarily invalid manifest. */ }
    if (mod && mod.isValid !== false) { register(mod, !previous?.priority && workspaceMod(root)); }
    else { candidates_.delete(root); if (previous) { select(previous.mod.id, previous.mod.game); } }
    // Update this candidate directly, including newly created dependencies. Ancestor
    // discovery caches remain valid; no directory traversal is needed for an event.
    return true;
  }

  function scanWarning(folder: string, error: unknown) {
    if (warnedFolders_.has(folder)) { return; }
    warnedFolders_.add(folder);
    logger.warn(`Cannot scan mods folder '${folder}': ${error instanceof Error ? error.message : String(error)}`);
  }

  /** add mod folder to scan */
  export function use(folder?: string, prioritize: boolean = false) {
    if (!folder?.trim()) {
      return;
    }

    folder = path.resolve(folder.trim());
    // A blank configuration must never fall back to the extension host's cwd,
    // and neither explicit roots nor symlink aliases may scan the entire disk.
    if (folder === path.parse(folder).root) { return; }
    try {
      folder = fs.realpathSync(folder);
      if (folder === path.parse(folder).root || !fs.statSync(folder).isDirectory()) { return; }
    } catch (error: any) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') { scanWarning(folder, error); }
      return;
    }

    if (prioritize) { workspaces_.add(folder); }
    if (folders_.has(folder)) {
      // already scanned
      return;
    }

    if (scan(folder, prioritize)) {
      folders_.add(folder);
      warnedFolders_.delete(folder);
    }
  }

  /** Directory I/O yields to the editor; concurrent callers share one scan.
   * Synchronous consumers retain use() for CLI and explicitly requested commands.
   */
  export async function useAsync(folder?: string, prioritize = false): Promise<void> {
    if (!folder?.trim()) { return; }
    folder = path.resolve(folder.trim());
    if (folder === path.parse(folder).root) { return; }
    try {
      folder = await fs.promises.realpath(folder);
      if (folder === path.parse(folder).root || !(await fs.promises.stat(folder)).isDirectory()) { return; }
    } catch (error: any) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') { scanWarning(folder, error); }
      return;
    }
    if (prioritize) { workspaces_.add(folder); }
    if (folders_.has(folder)) { return; }
    const key = folder;
    const previous = pending_.get(key);
    if (previous) {
      await previous;
      if (dirty_.has(key)) { return useAsync(key, prioritize); }
      return;
    }
    dirty_.delete(key);
    const revision = revision_;
    const ignore = discoveryIgnores(key);
    const scan = (async () => {
      let complete = true;
      const discovered = new Set<string>();
      const visited = new Set<string>();
      const visit = async (directory: string, depth: number, insideMod = false): Promise<void> => {
        try {
          const real = await fs.promises.realpath(directory);
          if (real === path.parse(real).root || visited.has(real)) { return; }
          visited.add(real);
          const entries = (await fs.promises.readdir(directory, { withFileTypes: true })).sort(compareEntries);
          for (const entry of entries) {
            const filename = path.join(directory, entry.name);
            if (isScanExcluded(path.relative(key, filename), ignore)) { continue; }
            try {
              if (isManifest(entry.name)) {
                if (entry.isFile() || entry.isSymbolicLink() && (await fs.promises.stat(filename)).isFile()) {
                  insideMod = true;
                  // Manifest files are small; yield between parsing them, too.
                  await new Promise<void>(resolve => setImmediate(resolve));
                  const mod = ModInfo.read(filename);
                  const root = rootOf(path.dirname(filename));
                  discovered.add(root);
                  if (!mod || mod.isValid === false) { complete = false; continue; }
                  // A manifest event may have updated/deleted this candidate while
                  // directory discovery was yielding. Never resurrect its old state.
                  if ((refreshed_.get(root) ?? 0) <= revision) {
                    register(mod, prioritize);
                  }
                }
              }
              else if ((insideMod || depth < 3) && !(prioritize && skipWorkspaceDirectory(entry.name))
                && (entry.isDirectory() || entry.isSymbolicLink() && (await fs.promises.stat(filename)).isDirectory())) {
                await visit(filename, depth + 1, insideMod);
              }
            } catch (error: any) {
              if (entry.isSymbolicLink() && ['ENOENT', 'ENOTDIR'].includes(error?.code)) { continue; }
              complete = false; scanWarning(filename, error);
            }
          }
        } catch (error) { complete = false; scanWarning(directory, error); }
      };
      await visit(key, 0);
      finishDiscovery(key, discovered, complete, revision);
      if (complete && !dirty_.has(key)) { folders_.add(key); warnedFolders_.delete(key); }
    })();
    pending_.set(key, scan);
    try { await scan; } finally { if (pending_.get(key) === scan) { pending_.delete(key); } }
    if (dirty_.has(key)) { await useAsync(key, prioritize); }
  }

  function scan(folder: string, prioritize: boolean) {
    // Stop unrelated branches after three levels; once a mod is found, discover
    // nested mods at any depth. Isolate unreadable subfolders for optional dependencies.
    dirty_.delete(folder);
    const revision = revision_;
    const modinfos: string[] = [];
    const ignore = discoveryIgnores(folder);
    const visited = new Set<string>();
    let complete = true;
    const visit = (directory: string, depth: number, insideMod = false) => {
      try {
        const real = fs.realpathSync(directory);
        if (real === path.parse(real).root || visited.has(real)) { return; }
        visited.add(real);
        const entries = fs.readdirSync(directory, { withFileTypes: true }).sort(compareEntries);
        for (const entry of entries) {
          const filename = path.join(directory, entry.name);
          if (isScanExcluded(path.relative(folder, filename), ignore)) { continue; }
          try {
            if (isManifest(entry.name)) {
              if (entry.isFile() || entry.isSymbolicLink() && fs.statSync(filename).isFile()) { insideMod = true; modinfos.push(filename); }
            }
            else if ((insideMod || depth < 3) && !(prioritize && skipWorkspaceDirectory(entry.name))
              && (entry.isDirectory() || entry.isSymbolicLink() && fs.statSync(filename).isDirectory())) {
              visit(filename, depth + 1, insideMod);
            }
          } catch (error: any) {
            if (entry.isSymbolicLink() && ['ENOENT', 'ENOTDIR'].includes(error?.code)) { continue; }
            complete = false;
            scanWarning(filename, error);
          }
        }
      } catch (error) {
        complete = false;
        scanWarning(directory, error);
      }
    };
    visit(folder, 0);

    const discovered = new Set(modinfos.map(filename => rootOf(path.dirname(filename))));
    for (const modinfoPath of modinfos) {
      try {
        const metaInfo = ModInfo.read(modinfoPath);
        if (!metaInfo || metaInfo.isValid === false) { complete = false; continue; }
        if ((refreshed_.get(rootOf(metaInfo.path)) ?? 0) <= revision) { register(metaInfo, prioritize); }
      } catch (error) { complete = false; scanWarning(modinfoPath, error); }
    }
    finishDiscovery(folder, discovered, complete, revision);
    return complete && !dirty_.has(folder);
  }

  /** Physical mod roots, including nested mods and duplicate IDs, below one workspace. */
  export function roots(folder: string): string[] {
    return [...(discoveredRoots_.get(rootOf(folder)) ?? [])];
  }

  /** A manifest or directory event makes the next discovery share a fresh traversal. */
  export function invalidateDiscovery(folder: string) {
    const root = rootOf(folder);
    const scanned = new Set([root, ...folders_, ...pending_.keys(), ...discoveredRoots_.keys()]);
    for (const folder of scanned) {
      const relative = path.relative(root, folder);
      if (relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
        folders_.delete(folder);
        dirty_.add(folder);
      }
    }
  }

  /** Resolve dependencies before their dependents, once each, within one game. */
  export function resolveDependencies(mod: ModInfo, orderedOnly = false): { mods: ModInfo[]; missing: string[] } {
    const mods: ModInfo[] = [], missing = new Set<string>(), seen = new Set<string>([mod.id]);
    const visit = (owner: ModInfo) => {
      const ids = orderedOnly ? owner.getRequiredLoadAfter() : owner.getAllDependencies();
      for (const id of ids) {
        if (typeof id !== 'string' || !id || seen.has(id)) { continue; }
        seen.add(id);
        const dependency = get(id, mod.game);
        if (!dependency) { missing.add(id); continue; }
        visit(dependency);
        mods.push(dependency);
      }
    };
    visit(mod);
    return { mods, missing: [...missing] };
  }

  export function getAllDependencies(modId: string, game?: GameVersion): ModInfo[] {
    const mod = get(modId, game);
    return mod ? resolveDependencies(mod).mods : [];
  }

  /** Deprecated. Use use() and getPath() instead. */
  export function getModFolder(modsFolder: string, modId: string, game?: GameVersion): string | undefined {
    use(modsFolder);
    return getPath(modId, game);
  }

  export function getPath(modId: string, game?: GameVersion): string | undefined {
    return get(modId, game)?.path;
  }

  /** Callers with a game context must pass it; ambiguous unscoped lookups fail closed. */
  export function get(modId: string, game?: GameVersion): ModInfo | undefined {
    if (game !== undefined) { return mods_.get(modKey(modId, game)); }
    const matches = [...mods_.values()].filter(mod => mod.id === modId);
    return matches.length === 1 ? matches[0] : undefined;
  }

  export function findMod(filePath: string) : ModInfo | undefined {
    const modFolder = searchModPath(filePath);
    const modMetaInfo = ModInfo.read(modFolder);

    if (modMetaInfo === undefined) {
      return undefined;
    }

    register(modMetaInfo);
    // An open document belongs to this physical mod, even if another installed
    // copy of its ID wins dependency version selection.
    return modMetaInfo;
  }
}
