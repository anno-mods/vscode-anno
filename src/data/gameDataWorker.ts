import { parentPort } from 'worker_threads';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { anno1800Archives, anno117ConfigArchives, archiveSignature, findAnno1800File, findAnno117File, initializeRdaIndexStorage } from './rdaIndex';
import { readAssetSymbols } from './symbolIndex';
import { deserializeMetadata, parseAssetMetadata, serializeMetadata } from './assetMetadataModel';
import { loadMetadataCache, validMetadata } from './assetMetadataCache';
import { runToolSync } from '../tools/runtime';
import { gameDataTool, nativeGameDataAvailable } from '../tools/nativeGameData';
import { prepareVanillaAssets } from './vanillaTemplateBaseline';
import type { IAsset } from '../anno/xml';

function validAssets(assets: any): assets is IAsset[] {
  return Array.isArray(assets) && assets.every(asset => !!asset && typeof asset.guid === 'string'
    && ['name', 'template', 'baseAsset', 'english'].every(key => asset[key] === undefined || typeof asset[key] === 'string')
    && (asset.properties === undefined || Array.isArray(asset.properties) && asset.properties.every((value: unknown) => typeof value === 'string')));
}
function shareProperties(assets: IAsset[]) {
  const lists = new Map<string, string[]>();
  for (const asset of assets) {
    if (!asset.properties) { continue; }
    const key = asset.properties.join(';'), shared = lists.get(key);
    if (shared) { asset.properties = shared; } else { lists.set(key, asset.properties); }
  }
}

export type GameDataJob = { type: 'database'; version: number; gamePath: string; storage: string; external: string; revision: string; extracted: boolean }
  | { type: 'file'; relative: string; version: number; gamePath: string; storage: string; external: string; extracted: boolean }
  // Historical separate jobs are retained only for benchmark baselines and isolated parser tests.
  | { type: 'symbols'; filename: string; cacheFile?: string; revision: string }
  | { type: 'metadata'; cacheFile?: string; signature: string; files?: { templates: string; properties: string; datasets: string; defaults: string } };
async function execute(job: GameDataJob): Promise<unknown> {
  if (job.type === 'database') {
    const started = Date.now();
    const cacheFile = path.join(job.storage, 'native-game-data', createHash('sha256').update(JSON.stringify([job.version, path.resolve(job.gamePath)])).digest('hex') + '.json');
    let database: any;
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (cached.formatVersion === 3 && cached.revision === job.revision && validAssets(cached.assets) && cached.assets.every((asset: IAsset) => asset.templateResolved === true) && validMetadata(cached.metadata)
        && Array.isArray(cached.propertyLists) && cached.propertyLists.every((list: unknown) => Array.isArray(list) && list.every(value => typeof value === 'string'))
        && cached.assets.every((asset: any) => asset.propertyList === undefined || Number.isInteger(asset.propertyList) && asset.propertyList >= 0 && asset.propertyList < cached.propertyLists.length)) {
        for (const asset of cached.assets) {
          if (asset.propertyList !== undefined) { asset.properties = cached.propertyLists[asset.propertyList]; delete asset.propertyList; }
        }
        database = cached;
      }
    } catch { /* Rebuild stale or corrupt snapshots. */ }
    const cacheHit = !!database;
    if (!database) {
      if (nativeGameDataAvailable(job.external, job.version)) {
        try {
          database = JSON.parse(runToolSync(job.external, gameDataTool(job.version), [
            '-c', 'index', '--source', job.gamePath, '-o', '-'
          ], { encoding: 'utf8', stdio: 'pipe', timeout: 120000, maxBuffer: 128 * 1024 * 1024 }));
          if (![1, 2].includes(database.formatVersion) || !validAssets(database.assets) || !validMetadata(database.metadata)) {
            throw new Error('Unsupported native game database format');
          }
          prepareVanillaAssets(database.assets, database.resolvedTemplates, database.formatVersion === 2 && database.templatesResolved === true);
        } catch { database = undefined; /* Partial sources or unavailable tools use the combined JS reader. */ }
      }
      if (!database) {
        const base = job.version === 8 ? 'data/base/config/export' : 'data/config/export/main/asset';
        const file = (relative: string) => execute({ type: 'file', relative, version: job.version, gamePath: job.gamePath,
          storage: job.storage, external: job.external, extracted: job.extracted }) as Promise<string>;
        const assets = readAssetSymbols(await file(base + '/assets.xml')).map(asset =>
          Object.fromEntries(Object.entries(asset).filter(([, value]) => value !== undefined)) as IAsset);
        prepareVanillaAssets(assets);
        database = { formatVersion: 2, assets };
        try {
          const paths = { templates: base + '/templates.xml', properties: base + (job.version === 8 ? '/properties-meta.xml' : '/properties-toolone.xml'),
            defaults: base + '/properties.xml', datasets: job.version === 8 ? 'data/base/config/game/datasets.xml' : base + '/datasets.xml' };
          const sources = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, relative]) =>
            [key, await fs.promises.readFile(await file(relative), 'utf8')]))) as { templates: string; properties: string; defaults: string; datasets: string };
          database.metadata = JSON.parse(JSON.stringify(serializeMetadata(parseAssetMetadata(sources))));
        } catch (error: any) {
          // A partial extraction can still supply symbols. Do not retain transient metadata failures.
          shareProperties(assets);
          return { assets, metadataError: error.message, cacheHit: false, durationMs: Date.now() - started };
        }
      }
      // Cache only what the editor consumes; warm starts need no native process or XML.
      const staging = cacheFile + '.' + process.pid + '.tmp';
      try {
        fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
        const propertyLists: string[][] = [], positions = new Map<string, number>();
        const assets = database.assets.map((asset: IAsset) => {
          if (!asset.properties) { return asset; }
          const key = asset.properties.join(';');
          let propertyList = positions.get(key);
          if (propertyList === undefined) { propertyList = propertyLists.length; positions.set(key, propertyList); propertyLists.push(asset.properties); }
          return { ...asset, properties: undefined, propertyList };
        });
        fs.writeFileSync(staging, JSON.stringify({ formatVersion: 3, revision: job.revision, assets, propertyLists, metadata: database.metadata }));
        fs.renameSync(staging, cacheFile);
      } catch { /* Optional cache must not prevent editing. */ }
      finally { try { fs.unlinkSync(staging); } catch {} }
    }
    if (!cacheHit) { shareProperties(database.assets); }
    return { assets: database.assets, metadata: deserializeMetadata(database.metadata), cacheHit, durationMs: Date.now() - started };
  }
  if (job.type === 'metadata') {
    const load = async () => {
      if (!job.files) { throw new Error('Metadata snapshot needs rebuilding'); }
      return parseAssetMetadata(Object.fromEntries(await Promise.all(Object.entries(job.files).map(async ([key, file]) => [key, await fs.promises.readFile(file, 'utf8')]))) as any);
    };
    return job.cacheFile ? loadMetadataCache(job.cacheFile, job.signature, load) : load();
  }
  if (job.type === 'file') {
    if (job.extracted) { return path.join(job.gamePath, job.relative); }
    if (nativeGameDataAvailable(job.external, job.version)) {
      if (job.relative.startsWith('/') || job.relative.split(/[\\/]/).includes('..') || /^[a-z]:/i.test(job.relative)) { throw new Error('Invalid game data path'); }
      const archives = job.version === 8 && job.relative.toLowerCase().startsWith('data/base/config/')
        ? anno117ConfigArchives(job.gamePath) : anno1800Archives(job.gamePath);
      const identity = createHash('sha256').update(JSON.stringify(archives.map(archiveSignature))).digest('hex').slice(0, 24);
      const target = path.join(job.storage, 'native-rda' + job.version, identity, job.relative);
      if (fs.existsSync(target)) { return target; }
      const data = runToolSync(job.external, gameDataTool(job.version), ['-c', 'read', '--source', job.gamePath, job.relative],
        { stdio: 'pipe', timeout: 120000, maxBuffer: 512 * 1024 * 1024 });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const staging = target + '.' + process.pid + '.tmp';
      try { fs.writeFileSync(staging, data); fs.renameSync(staging, target); }
      finally { try { fs.unlinkSync(staging); } catch {} }
      return target;
    }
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
  shareProperties(assets);
  return { assets, cacheHit, durationMs: Date.now() - started };
}
parentPort?.on('message', async (job: GameDataJob) => {
  try { parentPort!.postMessage({ result: await execute(job) }); }
  catch (error: any) { parentPort!.postMessage({ error: error?.stack ?? String(error) }); }
});
