import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import * as anno from '../anno';
import type { GameTarget } from '../tools/gameTarget';
import { readGameFileSync, resolveGameTarget } from '../tools/nativeGameData';
import * as logger from '../utils/logger';
import type { IAsset } from '../anno/xml';
import type { AssetMetadata } from './assetMetadataModel';
import * as editor from '../editor';
import { runGameDataJob } from './gameDataWorkerClient';
import { anno1800Archives, archiveSignature } from './rdaIndex';
import { scheduleGameDataCacheMaintenance } from './gameDataCache';

let _storageFolder: string;
let _asAbsolutePath: (relative: string) => string;

export function init(context: vscode.ExtensionContext) {
  databases.clear();
  _storageFolder = context.globalStorageUri.fsPath;
  scheduleGameDataCacheMaintenance(_storageFolder);
  _asAbsolutePath = context.asAbsolutePath;
}

export function get(relativePath: string, version: anno.GameVersion, sourceFilePath?: string): string {
  if (!editor.isGamePathExtracted({ version, filePath: sourceFilePath })) {
    return extractFromRda(relativePath, version, sourceFilePath);
  }
  else {
    return selectFromFolder(relativePath, version, sourceFilePath);
  }
}

/** Revision checks are stat-only; extraction and directory parsing stay in workers. */
export function sourceRevision(version: anno.GameVersion, sourceFilePath?: string): string {
  const options = { version, filePath: sourceFilePath }, folder = editor.getGamePath(options) ?? '';
  const files = editor.isGamePathExtracted(options) ? [path.join(folder,
    version === anno.GameVersion.Anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH, 'assets.xml'),
  path.join(folder, version === anno.GameVersion.Anno8 ? 'data/base/config/gui/texts_english.xml' : 'data/config/gui/texts_english.xml')]
    : anno1800Archives(folder);
  return JSON.stringify(files.map(filename => { try { return archiveSignature(filename); } catch { return [filename, 'missing']; } }));
}

export interface GameDatabase { assets: IAsset[]; metadata?: AssetMetadata; metadataError?: string; cacheHit: boolean; durationMs: number; }
const databases = new Map<string, { revision: string; promise: Promise<GameDatabase | undefined> }>();
/** Symbols and metadata share one native process and one in-memory snapshot. */
export function getDatabaseAsync(version: anno.GameVersion, sourceFilePath?: string): Promise<GameDatabase | undefined> {
  const options = { version, filePath: sourceFilePath }, gamePath = editor.getGamePath(options);
  if (!gamePath) { return Promise.resolve(undefined); }
  const base = version === anno.GameVersion.Anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
  const revision = editor.isGamePathExtracted(options) ? JSON.stringify([
    `${base}/assets.xml`, `${base}/templates.xml`, `${base}/properties.xml`,
    `${base}/${version === anno.GameVersion.Anno8 ? 'properties-meta.xml' : 'properties-toolone.xml'}`,
    version === anno.GameVersion.Anno8 ? 'data/base/config/game/datasets.xml' : `${base}/datasets.xml`,
    version === anno.GameVersion.Anno8 ? 'data/base/config/gui/texts_english.xml' : 'data/config/gui/texts_english.xml'
  ].map(relative => { try { return archiveSignature(path.join(gamePath, relative)); } catch { return [relative, 'missing']; } }))
    : sourceRevision(version, sourceFilePath);
  const key = JSON.stringify([version, path.resolve(gamePath)]), previous = databases.get(key);
  if (previous?.revision === revision) { return previous.promise; }
  const started = Date.now();
  const promise = runGameDataJob<GameDatabase>({ type: 'database', version, gamePath, storage: _storageFolder,
    external: _asAbsolutePath('./external'), revision, extracted: editor.isGamePathExtracted(options) });
  databases.set(key, { revision, promise });
  // Bound retained snapshots when switching between installations.
  if (databases.size > 2) { databases.delete(databases.keys().next().value!); }
  const discard = () => { if (databases.get(key)?.promise === promise) { databases.delete(key); } };
  void promise.then(database => {
    logger.log(`read ${anno.gameVersionName(version)} GUIDs from '${gamePath}': ${database.assets.length} GUIDs (${database.cacheHit ? 'cache read' : 'read'}: ${Date.now() - started}ms)`);
    if (!database.metadata) { discard(); }
  }, discard);
  return promise;
}

/** Background resolution/extraction for interactive editor features. */
export async function getAsync(relativePath: string, version: anno.GameVersion, sourceFilePath?: string): Promise<string> {
  const options = { version, filePath: sourceFilePath }, gamePath = editor.getGamePath(options);
  if (!gamePath) { throw new Error('Game path is not configured'); }
  if (editor.isGamePathExtracted(options)) { return path.join(gamePath, relativePath); }
  return runGameDataJob<string>({ type: 'file', relative: relativePath.replace(/\\/g, '/'), version, gamePath,
    extracted: false, storage: _storageFolder, external: _asAbsolutePath('./external') });
}
export function getAssetsXmlAsync(version: anno.GameVersion, sourceFilePath?: string): Promise<string> {
  const base = version === anno.GameVersion.Anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
  return getAsync(`${base}/assets.xml`, version, sourceFilePath);
}

function patchTargetPath(filePath: string, version: anno.GameVersion, modRoot?: string): string {
  const anno8 = version === anno.GameVersion.Anno8;
  const basePath = anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
  const basename = path.basename(filePath, path.extname(filePath));

  if (filePath.endsWith('export.bin.xml') || path.dirname(filePath).endsWith("infotips")) {
    return 'data/infotips/export.bin';
  }
  else if (basename.indexOf("templates") >= 0) {
    // TODO
    return path.join(basePath, 'templates.xml');
  }
  else if (basename.indexOf("texts_") >= 0) {
    // TODO
    return path.join((anno8 ? 'data/base/config/gui/' : 'data/config/gui/') + basename + '.xml');
  }
  else if (modRoot && (filePath.endsWith('.cfg.xml') || filePath.endsWith('.fc.xml'))) {
    // TODO
    const relative = path.relative(modRoot, filePath);
    return relative.substring(0, relative.length - 4);
  }

  if (modRoot) {
    const relative = path.relative(modRoot, filePath);
    // Included asset fragments and the modinfo command still target assets.xml.
    if (relative.startsWith('data' + path.sep) && relative.endsWith('.xml')
        && !/^assets.*\.xml$/.test(path.basename(filePath)) && !filePath.endsWith('.include.xml')) {
      return relative;
    }
  }

  return path.join(basePath, 'assets.xml');
}

export function getPatchTarget(filePath: string, version: anno.GameVersion, modRoot?: string): GameTarget {
  return getTarget(patchTargetPath(filePath, version, modRoot), version, filePath);
}

export async function getPatchTargetAsync(filePath: string, version: anno.GameVersion, modRoot?: string): Promise<GameTarget> {
  const relative = patchTargetPath(filePath, version, modRoot);
  try { return await getTargetAsync(relative, version, filePath); }
  catch (error) {
    logger.error(`Couldn't read '${relative}': ${error}`);
    return '';
  }
}

export function getAssetsXml(version: anno.GameVersion, sourceFilePath?: string) {
  const anno8 = version === anno.GameVersion.Anno8;
  const basePath = anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
  return getTarget(path.join(basePath, 'assets.xml'), version, sourceFilePath);
}

function extractFromRda(relativePath: string, version: anno.GameVersion, sourceFilePath?: string) {
  const options = { version, filePath: sourceFilePath };
  const gamePath = editor.getGamePath(options);
  const missing = `<anno.${editor.getGamePathSetting(options)}>/${relativePath}`;
  if (!gamePath) { return missing; }
  try {
    return readGameFileSync(_asAbsolutePath('./external'), version, gamePath, relativePath, _storageFolder);
  } catch (error: any) {
    logger.error(`Couldn't read '${relativePath}' from '${gamePath}': ${error.message}`);
    return missing;
  }
}

function selectFromFolder(relativePath: string, version: anno.GameVersion, sourceFilePath?: string) {
  return path.join(editor.getGamePath({ version, filePath: sourceFilePath }) ?? '', relativePath);
}


export function getTarget(relativePath: string, version: anno.GameVersion, sourceFilePath?: string): GameTarget {
  const options = { version, filePath: sourceFilePath }, gamePath = editor.getGamePath(options);
  if (editor.isGamePathExtracted(options)) { return selectFromFolder(relativePath, version, sourceFilePath); }
  if (!gamePath) { return `<anno.${editor.getGamePathSetting(options)}>/${relativePath}`; }
  try { return resolveGameTarget(_asAbsolutePath('./external'), version, gamePath, relativePath, _storageFolder); }
  catch (error) { logger.error(`Couldn't resolve '${relativePath}': ${error}`); return ''; }
}

export async function getTargetAsync(relativePath: string, version: anno.GameVersion, sourceFilePath?: string): Promise<GameTarget> {
  const options = { version, filePath: sourceFilePath }, gamePath = editor.getGamePath(options);
  if (!gamePath) { throw new Error('Game path is not configured'); }
  if (editor.isGamePathExtracted(options)) { return path.join(gamePath, relativePath); }
  return runGameDataJob<GameTarget>({ type: 'target', relative: relativePath.replace(/\\/g, '/'), version, gamePath,
    extracted: false, storage: _storageFolder, external: _asAbsolutePath('./external') });
}
