import { parentPort } from 'worker_threads';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { readAssetSymbols, readEnglishNames, readInlineEnglishNames } from './symbolIndex';
import { prepareEnglishNames } from './assetNames';
import { deserializeMetadata, parseAssetMetadata, serializeMetadata } from './assetMetadataModel';
import { validMetadata } from './assetMetadataCache';
import { runToolSync } from '../tools/runtime';
import { gameDataTool, nativeGameDataAvailable, requireNativeGameData, readGameFileSync, resolveGameTarget } from '../tools/nativeGameData';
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
  | { type: 'file' | 'target'; relative: string; version: number; gamePath: string; storage: string; external: string; extracted: boolean };
async function execute(job: GameDataJob): Promise<unknown> {
  if (job.type === 'database') {
    if (!job.extracted) { requireNativeGameData(job.external, job.version); }
    const started = Date.now();
    const cacheFile = path.join(job.storage, 'native-game-data', createHash('sha256').update(JSON.stringify([job.version, path.resolve(job.gamePath)])).digest('hex') + '.json');
    let database: any;
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (cached.formatVersion === 4 && cached.revision === job.revision && validAssets(cached.assets) && cached.assets.every((asset: IAsset) => asset.templateResolved === true) && validMetadata(cached.metadata)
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
      const base = job.version === 8 ? 'data/base/config/export' : 'data/config/export/main/asset';
      const file = (relative: string) => execute({ type: 'file', relative, version: job.version, gamePath: job.gamePath,
        storage: job.storage, external: job.external, extracted: job.extracted }) as Promise<string>;
      if (nativeGameDataAvailable(job.external, job.version)) {
        try {
          database = JSON.parse(runToolSync(job.external, gameDataTool(job.version), [
            'index', job.version === 8 ? '117' : '1800', '--source', job.gamePath, '-o', '-'
          ], { encoding: 'utf8', stdio: 'pipe', timeout: 120000, maxBuffer: 128 * 1024 * 1024 }));
          if (database.formatVersion !== 2 || database.templatesResolved !== true || !validAssets(database.assets) || !validMetadata(database.metadata)) {
            throw new Error('Unsupported native game database format');
          }
          prepareVanillaAssets(database.assets, true);
          const hasEnglishExport = database.texts && Object.keys(database.texts).length > 0;
          prepareEnglishNames(database.assets, database.texts);
          delete database.texts;
          if (!hasEnglishExport) {
            // Partial extractions may omit the localization export entirely.
            // Normal installations use that export without rescanning assets XML.
            readInlineEnglishNames(await file(base + '/assets.xml'), database.assets);
          }
        } catch { database = undefined; /* Partial sources use the combined XML reader; archive reads still require annomod. */ }
      }
      if (!database) {
        const assets = readAssetSymbols(await file(base + '/assets.xml')).map(asset =>
          Object.fromEntries(Object.entries(asset).filter(([, value]) => value !== undefined)) as IAsset);
        prepareVanillaAssets(assets);
        try {
          readEnglishNames(await file(job.version === 8 ? 'data/base/config/gui/texts_english.xml' : 'data/config/gui/texts_english.xml'), assets);
        } catch { /* Optional localization export: inline labels and internal names remain available. */ }
        prepareEnglishNames(assets);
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
        fs.writeFileSync(staging, JSON.stringify({ formatVersion: 4, revision: job.revision, assets, propertyLists, metadata: database.metadata }));
        fs.renameSync(staging, cacheFile);
      } catch { /* Optional cache must not prevent editing. */ }
      finally { try { fs.unlinkSync(staging); } catch {} }
    }
    if (!cacheHit) { shareProperties(database.assets); }
    return { assets: database.assets, metadata: deserializeMetadata(database.metadata), cacheHit, durationMs: Date.now() - started };
  }
  if (job.extracted) { return path.join(job.gamePath, job.relative); }
  return job.type === 'target' ? resolveGameTarget(job.external, job.version, job.gamePath, job.relative, job.storage)
    : readGameFileSync(job.external, job.version, job.gamePath, job.relative, job.storage);
}
parentPort?.on('message', async (job: GameDataJob) => {
  try { parentPort!.postMessage({ result: await execute(job) }); }
  catch (error: any) { parentPort!.postMessage({ error: error?.stack ?? String(error) }); }
});
