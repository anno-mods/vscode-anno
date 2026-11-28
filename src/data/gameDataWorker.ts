import { parentPort } from 'worker_threads';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { archiveSignature, findAnno1800File, findAnno117File, initializeRdaIndexStorage } from './rdaIndex';
import { readAssetSymbols } from './symbolIndex';
import { parseAssetMetadata } from './assetMetadataModel';
import { loadMetadataCache } from './assetMetadataCache';
import { runToolSync } from '../tools/runtime';
import type { IAsset } from '../anno/xml';

export type GameDataJob = { type: 'file'; relative: string; version: number; gamePath: string; storage: string; external: string; extracted: boolean }
  | { type: 'symbols'; filename: string; cacheFile?: string; revision: string }
  | { type: 'metadata'; cacheFile?: string; signature: string; files?: { templates: string; properties: string; datasets: string; defaults: string } };
async function execute(job: GameDataJob): Promise<unknown> {
  if (job.type === 'metadata') {
    const load = async () => {
      if (!job.files) { throw new Error('Metadata snapshot needs rebuilding'); }
      return parseAssetMetadata(Object.fromEntries(await Promise.all(Object.entries(job.files).map(async ([key, file]) => [key, await fs.promises.readFile(file, 'utf8')]))) as any);
    };
    return job.cacheFile ? loadMetadataCache(job.cacheFile, job.signature, load) : load();
  }
  if (job.type === 'file') {
    if (job.extracted) { return path.join(job.gamePath, job.relative); }
    initializeRdaIndexStorage(path.join(job.storage, 'rda-indices'));
    const found = job.version === 7 ? findAnno1800File(job.gamePath, job.relative)
      : job.relative.toLowerCase().startsWith('data/base/config/') ? findAnno117File(job.gamePath, job.relative) : undefined;
    const archive = found?.archive ?? (job.version === 8 ? path.join(job.gamePath, 'maindata', path.posix.dirname(job.relative).endsWith('/infotips') ? 'infotips.rda' : 'config.rda') : undefined);
    if (!archive) { throw new Error(`Game archive does not contain ${job.relative}`); }
    const relative = found?.relativePath ?? job.relative;
    if (relative.startsWith('/') || relative.split('/').includes('..') || /^[a-z]:/i.test(relative)) { throw new Error('Invalid game data path'); }
    const identity = createHash('sha256').update(archiveSignature(archive)).digest('hex').slice(0, 24);
    const cache = path.join(job.storage, 'rda' + job.version, identity), target = path.join(cache, relative);
    if (fs.existsSync(target)) { return target; }
    fs.mkdirSync(cache, { recursive: true });
    const staging = fs.mkdtempSync(path.join(cache, '.extract-'));
    try {
      runToolSync(job.external, 'rda', ['extract', '-f', archive, '--filter', `^${relative.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, '-y', '-o', staging, '-n'], { timeout: 120000, maxBuffer: 10 * 1024 * 1024 });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(path.join(staging, relative), target);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
    return target;
  }
  const started = Date.now();
  let cacheHit = false;
  let assets: IAsset[] | undefined;
  if (job.cacheFile) {
    try {
      const cached = JSON.parse(fs.readFileSync(job.cacheFile, 'utf8'));
      if (cached.revision === job.revision && Array.isArray(cached.assets) && cached.assets.every((asset: IAsset) =>
        !!asset && typeof asset.guid === 'string' && ['name', 'template', 'baseAsset', 'english'].every(key =>
          (asset as any)[key] === undefined || typeof (asset as any)[key] === 'string')
        && (asset.properties === undefined || Array.isArray(asset.properties) && asset.properties.every(value => typeof value === 'string')))) { assets = cached.assets; cacheHit = true; }
    } catch { /* Rebuild obsolete or invalid snapshots. */ }
  }
  if (!assets) {
    assets = readAssetSymbols(job.filename);
    if (job.cacheFile) {
      const temporary = job.cacheFile + '.' + process.pid + '.' + Math.random().toString(16).slice(2) + '.tmp';
      try {
        fs.mkdirSync(path.dirname(job.cacheFile), { recursive: true });
        fs.writeFileSync(temporary, JSON.stringify({ revision: job.revision, assets }));
        fs.renameSync(temporary, job.cacheFile);
      } catch { /* Cache failures do not disable editing. */ }
      finally { try { fs.unlinkSync(temporary); } catch {} }
    }
  }
  const lists = new Map<string, string[]>();
  for (const asset of assets) {
    if (!asset.properties) { continue; }
    const key = asset.properties.join(';'), shared = lists.get(key);
    if (shared) { asset.properties = shared; } else { lists.set(key, asset.properties); }
  }
  return { assets, cacheHit, durationMs: Date.now() - started };
}
parentPort?.on('message', async (job: GameDataJob) => {
  try { parentPort!.postMessage({ result: await execute(job) }); }
  catch (error: any) { parentPort!.postMessage({ error: error?.stack ?? String(error) }); }
});
