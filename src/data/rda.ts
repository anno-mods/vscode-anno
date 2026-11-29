import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as vscode from 'vscode';

import * as anno from '../anno';
import * as rdaConsole from '../tools/rdaConsole';
import * as logger from '../utils/logger';
import type { IAsset } from '../anno/xml';
import type { AssetMetadata } from './assetMetadataModel';
import * as editor from '../editor';
import { runGameDataJob } from './gameDataWorkerClient';
import { anno1800Archives, anno117ConfigArchives, archiveSignature, findAnno1800File, findAnno117File, initializeRdaIndexStorage } from './rdaIndex';

let _storageFolder: string;
let _asAbsolutePath: (relative: string) => string;

export function init(context: vscode.ExtensionContext) {
  databases.clear();
  _storageFolder = context.globalStorageUri.fsPath;
  _asAbsolutePath = context.asAbsolutePath;
  initializeRdaIndexStorage(path.join(_storageFolder, 'rda-indices'));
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
    version === anno.GameVersion.Anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH, 'assets.xml')]
    : version === anno.GameVersion.Anno8 ? anno117ConfigArchives(folder) : anno1800Archives(folder);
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
  const promise = runGameDataJob<GameDatabase>({ type: 'database', version, gamePath, storage: _storageFolder,
    external: _asAbsolutePath('./external'), revision, extracted: editor.isGamePathExtracted(options) });
  databases.set(key, { revision, promise });
  // Bound retained snapshots when switching between installations.
  if (databases.size > 2) { databases.delete(databases.keys().next().value!); }
  const discard = () => { if (databases.get(key)?.promise === promise) { databases.delete(key); } };
  void promise.then(database => { if (!database.metadata) { discard(); } }, discard);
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

export function getPatchTarget(filePath: string, version: anno.GameVersion, modRoot?: string): string {
  const anno8 = version === anno.GameVersion.Anno8;
  const basePath = anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
  const basename = path.basename(filePath, path.extname(filePath));

  if (filePath.endsWith('export.bin.xml') || path.dirname(filePath).endsWith("infotips")) {
    return get('data/infotips/export.bin', version, filePath);
  }
  else if (basename.indexOf("templates") >= 0) {
    // TODO
    return get(path.join(basePath, 'templates.xml'), version, filePath);
  }
  else if (basename.indexOf("texts_") >= 0) {
    // TODO
    return get(path.join((anno8 ? 'data/base/config/gui/' : 'data/config/gui/') + basename + '.xml'), version, filePath);
  }
  else if (modRoot && (filePath.endsWith('.cfg.xml') || filePath.endsWith('.fc.xml'))) {
    // TODO
    const relative = path.relative(modRoot, filePath);
    return get(relative.substring(0, relative.length - 4), version, filePath);
  }

  return get(path.join(basePath, 'assets.xml'), version, filePath);
}

export function getAssetsXml(version: anno.GameVersion, sourceFilePath?: string) {
  const anno8 = version === anno.GameVersion.Anno8;
  const basePath = anno8 ? anno.ANNO8_ASSETS_PATH : anno.ANNO7_ASSETS_PATH;
  return get(path.join(basePath, 'assets.xml'), version, sourceFilePath);
}

function extractFromRda(relativePath: string, version: anno.GameVersion, sourceFilePath?: string) {
  const options = { version, filePath: sourceFilePath };
  const gamePath = editor.getGamePath(options);
  const missing = `<anno.${editor.getGamePathSetting(options)}>/${relativePath}`;
  if (!gamePath) { return missing; }
  try {
    relativePath = relativePath.replace(/\\/g, '/');
    let rdaPath: string;
    if (version === anno.GameVersion.Anno7) {
      const match = findAnno1800File(gamePath, relativePath);
      if (!match) { return missing; }
      rdaPath = match.archive;
      relativePath = match.relativePath;
    } else if (relativePath.toLowerCase().startsWith('data/base/config/')) {
      const match = findAnno117File(gamePath, relativePath);
      if (!match) { return missing; }
      rdaPath = match.archive;
      relativePath = match.relativePath;
    } else {
      const rdaName = path.posix.dirname(relativePath).endsWith('/infotips') ? 'infotips.rda' : 'config.rda';
      rdaPath = path.join(gamePath, 'maindata', rdaName);
    }
    if (relativePath.startsWith('/') || relativePath.split('/').includes('..') || /^[a-z]:/i.test(relativePath)) {
      throw new Error(`Invalid game data path: ${relativePath}`);
    }
    // Archive identity and metadata invalidate old files even after a change of archive selection.
    const identity = createHash('sha256').update(archiveSignature(rdaPath)).digest('hex').slice(0, 24);
    const cache = path.join(_storageFolder, 'rda' + version.toString(), identity);
    const absolutePath = path.join(cache, relativePath);
    if (fs.existsSync(absolutePath)) { return absolutePath; }
    fs.mkdirSync(cache, { recursive: true });
    const staging = fs.mkdtempSync(path.join(cache, '.extract-'));
    try {
      if (!rdaConsole.extract(rdaPath, staging, relativePath, _asAbsolutePath, version)) { return missing; }
      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      fs.renameSync(path.join(staging, relativePath), absolutePath);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
    return absolutePath;
  } catch (error: any) {
    logger.error(`Couldn't read '${relativePath}' from '${gamePath}': ${error.message}`);
    return missing;
  }
}

function selectFromFolder(relativePath: string, version: anno.GameVersion, sourceFilePath?: string) {
  return path.join(editor.getGamePath({ version, filePath: sourceFilePath }) ?? '', relativePath);
}
