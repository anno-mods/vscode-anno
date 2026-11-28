import * as fs from 'fs';
import * as path from 'path';

import { ModInfo, searchModPath } from '../anno';
import * as logger from '../utils/logger';

export namespace ModRegistry {
  let mods_: { [index: string]: ModInfo } = {};
  let folders_: Set<string> = new Set<string>();
  const warnedFolders_ = new Set<string>();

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
            else if (depth < 3 && (entry.isDirectory() || entry.isSymbolicLink() && fs.statSync(filename).isDirectory())) {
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
        const existingEntry = mods_[metaInfo.id];
        if (!existingEntry
          || metaInfo.version.isGreaterThan(existingEntry.version)
          || (prioritize && metaInfo.version.isEqualTo(existingEntry.version))) {
          mods_[metaInfo.id] = metaInfo;
        }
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

    // TODO why would I read it first, then only assign it if it wasn't already there?
    if (mods_[modMetaInfo.id] === undefined) {
      mods_[modMetaInfo.id] = modMetaInfo;
      return modMetaInfo;
    }

    return mods_[modMetaInfo.id];
  }
}
