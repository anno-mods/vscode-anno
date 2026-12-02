/** Best-effort maintenance of extension-owned game-data caches. */
import * as fs from 'fs';
import * as path from 'path';

const scheduled = new Map<string, number>();

export function scheduleGameDataCacheMaintenance(storage: string): void {
  const now = Date.now(), previous = scheduled.get(storage);
  if (previous !== undefined && now - previous < 60 * 60 * 1000) { return; }
  scheduled.set(storage, now);
  void maintainGameDataCache(storage).catch(() => {});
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

export async function maintainGameDataCache(storage: string): Promise<void> {
  // Retire old symbol/metadata layouts while preserving current template views.
  for (const name of ['rda7', 'rda8', 'symbols']) { await remove(path.join(storage, name)); }
  const metadata = path.join(storage, 'asset-metadata');
  for (const entry of await entries(metadata)) {
    if (entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name)) { await remove(path.join(metadata, entry.name)); }
  }

  // Raw extraction caches are retired. Preserve unrelated entries and never follow links.
  const folder = path.join(storage, 'game-files');
  for (const entry of await entries(folder)) {
    if (/^[a-f0-9]{24}$/.test(entry.name)) { await remove(path.join(folder, entry.name)); }
  }
}
