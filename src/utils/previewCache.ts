import * as fs from 'fs';
import * as path from 'path';

/** Prune only completed preview artifacts; callers run this when no preview is open. */
export async function prunePreviewCache(cache: string, limit = 512 * 1024 * 1024): Promise<void> {
  const files: { file: string; size: number; used: number }[] = [];
  for (const name of await fs.promises.readdir(cache).catch(() => [] as string[])) {
    if (!/^[a-f0-9]{64}\.(glb|png|rdm)$/.test(name)) { continue; }
    const file = path.join(cache, name), stat = await fs.promises.lstat(file).catch(() => undefined);
    if (stat?.isFile()) { files.push({ file, size: stat.size, used: stat.mtimeMs }); }
  }
  let total = files.reduce((sum, f) => sum + f.size, 0);
  for (const entry of files.sort((a, b) => a.used - b.used)) {
    if (total <= limit) { break; }
    await fs.promises.unlink(entry.file).catch(() => {}); total -= entry.size;
  }
}
