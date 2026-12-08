import { parentPort } from 'worker_threads';
import { gameDataPaths } from '../anno/gameDataPaths';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { parseAssetSymbols, parseEnglishNames, parseInlineEnglishNames } from './symbolIndex';
import { prepareEnglishNames } from './assetNames';
import { deserializeMetadata, parseAssetMetadata, serializeMetadata } from './assetMetadataModel';
import { validMetadata } from './assetMetadataCache';
import { runToolSync } from '../tools/runtime';
import { gameDataTool, requireGameDataSource, requireNativeGameData, readGameFileSync, resolveGameTarget } from '../tools/nativeGameData';
import { errorMessage } from '../utils/errors';
import { prepareVanillaAssets } from './vanillaTemplateBaseline';
import { read2070Assets, parse2070Texts } from './anno2070';
import type { IAsset } from '../anno/xml';

function validAssets(assets: any): assets is IAsset[] {
  return Array.isArray(assets) && assets.every(asset => !!asset && typeof asset.guid === 'string'
    && ['name', 'template', 'baseAsset', 'english', 'vanillaFile'].every(key => asset[key] === undefined || typeof asset[key] === 'string')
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
  requireGameDataSource(job.gamePath, job.version);
  requireNativeGameData(job.external, job.version);
  if (job.type === 'database') {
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
      const paths = gameDataPaths(job.version);
      const file = (relative: string) => execute({ type: 'file', relative, version: job.version, gamePath: job.gamePath,
        storage: job.storage, external: job.external, extracted: job.extracted }) as Promise<Uint8Array>;
      try {
        // The native 2070 adapter does not expose metadata indexing yet.
        if (job.version === 5) { throw new Error('Use the 2070 XML exports'); }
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
          parseInlineEnglishNames(await file(paths.assets), database.assets);
        }
      } catch { database = undefined; /* Partial sources use the combined XML reader. */ }
      if (!database) {
        const assets = (job.version === 5 ? await read2070Assets(file) : parseAssetSymbols(await file(paths.assets))).map(asset =>
          Object.fromEntries(Object.entries(asset).filter(([, value]) => value !== undefined)) as IAsset);
        prepareVanillaAssets(assets);
        if (job.version === 5) {
          const files: { path: string }[] = job.extracted
            ? [] : JSON.parse(runToolSync(job.external, 'annomod', ['list', '--source', job.gamePath, '--filter', 'data/loca/eng/txt/**/*.txt', '--json'],
              { encoding: 'utf8', timeout: 30000, maxBuffer: 10 * 1024 * 1024 }));
          if (job.extracted) {
            const visit = (folder: string) => {
              if (!fs.existsSync(folder)) { return; }
              for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
                const filename = path.join(folder, entry.name);
                if (entry.isDirectory()) { visit(filename); }
                else if (entry.name.endsWith('.txt')) { files.push({ path: path.relative(job.gamePath, filename) }); }
              }
            };
            visit(path.join(job.gamePath, 'data/loca/eng/txt'));
          }
          const texts: Record<string, string> = {};
          for (const entry of files) { Object.assign(texts, parse2070Texts(await file(entry.path))); }
          prepareEnglishNames(assets, texts);
        }
        try {
          if (job.version !== 5) { parseEnglishNames(await file(paths.texts), assets); }
        } catch { /* Optional localization export: inline labels and internal names remain available. */ }
        prepareEnglishNames(assets);
        database = { formatVersion: 2, assets };
        try {
          const { templates, properties, defaults, datasets } = paths;
          const sources = Object.fromEntries(await Promise.all(Object.entries({ templates, properties, defaults, datasets }).map(async ([key, relative]) =>
            [key, Buffer.from(await file(relative)).toString('utf8')]))) as { templates: string; properties: string; defaults: string; datasets: string };
          database.metadata = JSON.parse(JSON.stringify(serializeMetadata(parseAssetMetadata(sources))));
        } catch (error: any) {
          // A partial extraction can still supply symbols. Do not retain transient metadata failures.
          shareProperties(assets);
          return { assets, metadataError: errorMessage(error), cacheHit: false, durationMs: Date.now() - started };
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
  if (job.extracted) { return job.type === 'target' ? path.join(job.gamePath, job.relative) : fs.promises.readFile(path.join(job.gamePath, job.relative)); }
  return job.type === 'target' ? resolveGameTarget(job.external, job.version, job.gamePath, job.relative)
    : readGameFileSync(job.external, job.version, job.gamePath, job.relative);
}
parentPort?.on('message', async (job: GameDataJob) => {
  try { parentPort!.postMessage({ result: await execute(job) }); }
  catch (error: any) { parentPort!.postMessage({ error: errorMessage(error), stack: error?.stack }); }
});
