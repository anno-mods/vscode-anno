import * as fs from 'fs';
import * as path from 'path';

import { ModInfo, searchModPath } from '../anno';
import * as logger from '../utils/logger';
import { skipWorkspaceDirectory } from './workspaceScan';

export namespace ModRegistry {
  let mods_: { [index: string]: ModInfo } = {};
  let folders_: Set<string> = new Set<string>();
  const warnedFolders_ = new Set<string>();
  const candidates_ = new Map<string, { mod: ModInfo; priority: number }>();
  let priority_ = 0;
  const pending_ = new Map<string, Promise<void>>();
  let revision_ = 0;

  function rootOf(folder: string) {
    try { return fs.realpathSync(folder); } catch { return path.resolve(folder); }
  }

  function select(id: string) {
    let selected: { mod: ModInfo; priority: number } | undefined;
    for (const candidate of candidates_.values()) {
      if (candidate.mod.id !== id) { continue; }
      if (!selected || candidate.mod.version.isGreaterThan(selected.mod.version)
        || candidate.mod.version.isEqualTo(selected.mod.version) && candidate.priority > selected.priority) { selected = candidate; }
    }
    if (selected) { mods_[id] = selected.mod; } else { delete mods_[id]; }
  }

  function register(mod: ModInfo, prioritize = false) {
    const root = rootOf(mod.path), previous = candidates_.get(root);
    candidates_.set(root, { mod, priority: prioritize ? ++priority_ : previous?.priority ?? 0 });
    if (previous && previous.mod.id !== mod.id) { select(previous.mod.id); }
    select(mod.id);
  }

  /** Refresh one physical manifest without replacing a higher-priority copy elsewhere. */
  export function refreshMod(folder: string) {
    revision_++;
    const root = rootOf(folder), previous = candidates_.get(root);
    let mod: ModInfo | undefined;
    try { mod = ModInfo.read(root, true); } catch { /* Deleted/temporarily invalid manifest. */ }
    if (mod && mod.isValid !== false) { register(mod); }
    else { candidates_.delete(root); if (previous) { select(previous.mod.id); } }
    // A newly created dependency must be discoverable on the next use, too.
    for (const folder of [...folders_]) {
      const relative = path.relative(folder, root);
      if (!relative || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) { folders_.delete(folder); }
    }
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

    if (folders_.has(folder)) {
      // already scanned
      return;
    }

    logger.log('add to mod registry: ' + folder);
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
    if (folders_.has(folder)) { return; }
    const key = folder;
    const previous = pending_.get(key);
    if (previous) { return previous; }
    const revision = revision_, started = Date.now();
    const scan = (async () => {
      let complete = true, directories = 0, manifests = 0;
      const visited = new Set<string>();
      const visit = async (directory: string, depth: number): Promise<void> => {
        try {
          const real = await fs.promises.realpath(directory);
          if (real === path.parse(real).root || visited.has(real)) { return; }
          visited.add(real);
          const entries = (await fs.promises.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
          directories++;
          for (const entry of entries) {
            const filename = path.join(directory, entry.name);
            try {
              if (entry.name === 'modinfo.json' || entry.name === 'modinfo.jsonc') {
                if (entry.isFile() || entry.isSymbolicLink() && (await fs.promises.stat(filename)).isFile()) {
                  // Manifest files are small; yield between parsing them, too.
                  await new Promise<void>(resolve => setImmediate(resolve));
                  const mod = ModInfo.read(filename);
                  if (mod) { register(mod, prioritize); manifests++; }
                }
              }
              else if (depth < 3 && !(prioritize && skipWorkspaceDirectory(entry.name))
                && (entry.isDirectory() || entry.isSymbolicLink() && (await fs.promises.stat(filename)).isDirectory())) {
                await visit(filename, depth + 1);
              }
            } catch (error) { complete = false; scanWarning(filename, error); }
          }
        } catch (error) { complete = false; scanWarning(directory, error); }
      };
      await visit(key, 0);
      if (complete && revision === revision_) { folders_.add(key); warnedFolders_.delete(key); }
      logger.log(`[scan] Mod discovery: ${Date.now() - started}ms, ${directories} directories, ${manifests} manifests (${key}).`);
    })();
    pending_.set(key, scan);
    try { await scan; } finally { if (pending_.get(key) === scan) { pending_.delete(key); } }
  }

  function scan(folder: string, prioritize: boolean) {
    // Match the former glob's root + three directory levels, isolating unreadable
    // subfolders so one optional dependency cannot abort extension activation.
    const modinfos: string[] = [];
    const visited = new Set<string>();
    let complete = true;
    const visit = (directory: string, depth: number) => {
      try {
        const real = fs.realpathSync(directory);
        if (real === path.parse(real).root || visited.has(real)) { return; }
        visited.add(real);
        const entries = fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          const filename = path.join(directory, entry.name);
          try {
            if (entry.name === 'modinfo.json' || entry.name === 'modinfo.jsonc') {
              if (entry.isFile() || entry.isSymbolicLink() && fs.statSync(filename).isFile()) { modinfos.push(filename); }
            }
            else if (depth < 3 && !(prioritize && skipWorkspaceDirectory(entry.name))
              && (entry.isDirectory() || entry.isSymbolicLink() && fs.statSync(filename).isDirectory())) {
              visit(filename, depth + 1);
            }
          } catch (error) {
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

    for (const modinfoPath of modinfos) {
      const metaInfo = ModInfo.read(modinfoPath);
      if (metaInfo) {
        register(metaInfo, prioritize);
      }
    }
    return complete;
  }

  /** (re-)scan for GUIDs */
  export function getAllDependencies(modId: string) : ModInfo[] {
    const mod = get(modId);
    if (!mod) {
      return [];
    }

    const dependencies = mod.getAllDependencies();
    return dependencies.map((e: string) => get(e)).filter((e: ModInfo | undefined) => e !== undefined);
  }

  /** Deprecated. Use `use` and `get` instead. */
  export function getModFolder(modsFolder: string, modId: string): string | undefined {
    use(modsFolder);
    return mods_[modId]?.path;
  }

  /** get mod path */
  export function getPath(modId: string): string | undefined {
    return mods_[modId]?.path;
  }

  /** get mod meta info */
  export function get(modId: string) : ModInfo | undefined {
    return mods_[modId];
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
