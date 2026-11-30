/** Best-effort maintenance of extension-owned game-data caches. */
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

const day = 24 * 60 * 60 * 1000;
const scheduled = new Map<string, number>();

export function scheduleGameDataCacheMaintenance(storage: string): void {
  const now = Date.now(), previous = scheduled.get(storage);
  if (previous !== undefined && now - previous < 60 * 60 * 1000) { return; }
  scheduled.set(storage, now);
  void maintainGameDataCache(storage).catch(() => {});
}

/** Record use on cache hits too, so actively reused files do not expire. */
export function touchGameFileCache(directory: string, version: number, source: string): void {
  try {
    const now = new Date();
    fs.utimesSync(directory, now, now);
    const manifest = path.join(directory, '.source.json');
    if (!fs.existsSync(manifest)) {
      const key = createHash('sha256').update(JSON.stringify([version, path.resolve(source)])).digest('hex');
      // Exclusive creation also makes concurrent workers agree on one source identity.
      fs.writeFileSync(manifest, JSON.stringify({ source: key }), { flag: 'wx' });
    }
  } catch { /* Cache bookkeeping must not prevent reading a game file. */ }
}

async function entries(directory: string): Promise<fs.Dirent[]> {
  try {
    if (!(await fs.promises.lstat(directory)).isDirectory()) { return []; }
    return await fs.promises.readdir(directory, { withFileTypes: true });
  }
  catch { return []; }
}
async function remove(file: string): Promise<void> {
  try { await fs.promises.rm(file, { recursive: true, force: true }); }
  catch { /* In-use files or read-only storage can be retried on a later pass. */ }
}

export async function maintainGameDataCache(storage: string, now = Date.now()): Promise<void> {
  // These layouts were replaced by native-game-data and game-files. Keep the
  // current template-views subdirectory under asset-metadata.
  for (const name of ['rda7', 'rda8', 'symbols']) { await remove(path.join(storage, name)); }
  const metadata = path.join(storage, 'asset-metadata');
  for (const entry of await entries(metadata)) {
    if (entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name)) { await remove(path.join(metadata, entry.name)); }
  }

  const folder = path.join(storage, 'game-files');
  const generations: { directory: string; used: number; source?: string }[] = [];
  for (const entry of await entries(folder)) {
    if (!entry.isDirectory() || !/^[a-f0-9]{24}$/.test(entry.name)) { continue; }
    const directory = path.join(folder, entry.name);
    try {
      const used = (await fs.promises.stat(directory)).mtimeMs;
      let source: string | undefined;
      try {
        const data = JSON.parse(await fs.promises.readFile(path.join(directory, '.source.json'), 'utf8'));
        if (typeof data.source === 'string' && /^[a-f0-9]{64}$/.test(data.source)) { source = data.source; }
      } catch { /* Older generations are still eligible for age-based eviction. */ }
      generations.push({ directory, used, source });
    } catch { /* Another window may have removed this generation. */ }
  }
  const latest = new Map<string, number>();
  for (const entry of generations) {
    if (entry.source) { latest.set(entry.source, Math.max(latest.get(entry.source) ?? 0, entry.used)); }
  }
  for (const entry of generations) {
    // Keep recently used generations across windows and retain each installation's
    // newest generation. Expire all file caches after 30 days without use.
    const superseded = entry.source !== undefined && entry.used < latest.get(entry.source)!;
    const expiresAfter = superseded ? day : 30 * day;
    if (now - entry.used < expiresAfter) { continue; }
    try {
      // A worker may have touched the directory since the initial scan.
      if (now - (await fs.promises.stat(entry.directory)).mtimeMs >= expiresAfter) { await remove(entry.directory); }
    } catch { /* Already removed. */ }
  }
}
