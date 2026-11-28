import * as fs from 'fs';
import { glob } from 'glob';
import * as path from 'path';
import * as xmldoc from 'xmldoc';
import { createHash } from 'crypto';

import * as rda from './rda';
import * as anno from '../anno';
import * as editor from '../editor';
import * as modContext from '../editor/modContext';
import { AssetsDocument, ASSETS_FILENAME_PATTERN_STRICT, IAsset } from '../anno/xml';
import * as logger from '../utils/logger';

type GuidCache = Map<string, IAsset>;

export namespace SymbolRegistry {
  const _guidCache7: GuidCache = new Map<string, IAsset>();
  const _guidCache8: GuidCache = new Map<string, IAsset>();

  const _parsedMods: Set<string> = new Set<string>();
  const _parsedFiles: Set<string> = new Set<string>();

  let _generatedPath: string;
  let _storagePath: string | undefined;
  const _vanillaSources = new Map<anno.GameVersion, string>();
  const _inheritedTemplates = new WeakSet<IAsset>();

  function clearVanilla(version: anno.GameVersion) {
    const cache = version === anno.GameVersion.Anno7 ? _guidCache7 : _guidCache8;
    for (const [guid, symbol] of cache) {
      if (!symbol.modName) { cache.delete(guid); }
      else if (_inheritedTemplates.has(symbol)) { symbol.template = undefined; }
    }
  }

  /** unloads vanilla symbols, e.g. after changing gamePath */
  export function resetVanilla() {
    _vanillaSymbols7 = false;
    _vanillaSymbols8 = false;

    clearVanilla(anno.GameVersion.Anno7);
    clearVanilla(anno.GameVersion.Anno8);
    _vanillaSources.clear();
  }

  /** Does not resolve baseAsset to templates. Call resolveTemplate on individual symbols. */
  export function all(version?: anno.GameVersion, sourceFilePath?: string) {
    version ??= modContext.getVersion();

    if (!version) {
      version = anno.GameVersion.Anno7;
    }

    _useVanillaSymbols(version, sourceFilePath);

    return version === anno.GameVersion.Anno7 ? _guidCache7 : _guidCache8;
  }

  export function resolveTemplate(symbol: IAsset, version?: anno.GameVersion, sourceFilePath?: string) {
    // reresolve base assets
    if (symbol.baseAsset && !symbol.template) {
      symbol.template = SymbolRegistry.resolve(symbol.baseAsset, version, sourceFilePath)?.template;
      if (symbol.template) { _inheritedTemplates.add(symbol); }
    }
  }

  export function init(generatedPath: string, storagePath?: string) {
    _generatedPath = generatedPath;
    _storagePath = storagePath;
  }

  /** Scan GUIDs from folder excluding specified file.
   * Already scanned files will be skipped.
   */
  export function scanFolder(modinfo: anno.ModInfo, exceptFilePath?: string) {
    if (_parsedMods.has(modinfo.path)) {
      return;
    }
    _parsedMods.add(modinfo.path);

    logger.log(`read ${anno.gameVersionName(modinfo.game)} GUIDs from mod: '${modinfo.path}'`);
    const files = glob.sync(ASSETS_FILENAME_PATTERN_STRICT, { cwd: modinfo.path, nodir: true });
    for (let file of files) {
      const filePath = path.join(modinfo.path, file);
      if (filePath === exceptFilePath) {
        continue;
      }

      if (_parsedFiles.has(filePath)) {
        continue;
      }
      _parsedFiles.add(filePath);

      logger.log('read GUIDs from file: ' + file);
      _readGuidsFromFile(filePath, modinfo);
    }
  }

  /** Scan GUIDs from text.
   * Use this to update scanned files.
   */
  export function scanText(modinfo: anno.ModInfo, text: string, filePath: string) {
    // don't log. It would spam every few seconds on typing text
    // logger.log('read GUIDs from text: ' + filePath);
    _readGuidsFromText(text, filePath, modinfo);
  }

  function registerAll(assets: IAsset[], version: anno.GameVersion, modid?: string, sourceFilePath?: string) {
    const cache = all(version, sourceFilePath);
    for (var asset of assets) {
      asset.modName = modid;
      cache.set(asset.guid, asset);
    }
  }

  export function resolve(guid: string, version?: anno.GameVersion, sourceFilePath?: string) : IAsset | undefined {
    version ??= modContext.getVersion();
    if (!version) { version = anno.GameVersion.Anno7; }
    _useVanillaSymbols(version, sourceFilePath);

    return _resolve(guid, version, new Set<string>());
  }

  function _resolve(guid: string, version: anno.GameVersion, loopGuard: Set<string>) : IAsset | undefined {
    const entry = (version === anno.GameVersion.Anno7 ? _guidCache7 : _guidCache8).get(guid);
    if (entry?.baseAsset && !entry.template && !loopGuard.has(entry.baseAsset)) {
      loopGuard.add(guid);
      const base = _resolve(entry.baseAsset, version, loopGuard);
      if (base) {
        entry.template = base.template;
        if (entry.template) { _inheritedTemplates.add(entry); }
      }
    }

    return entry;
  }

  function _readGuidsFromFile(filePath: string, modinfo: anno.ModInfo) {
    const text = fs.readFileSync(filePath, 'utf8');
    _readGuidsFromText(text, filePath, modinfo);
  }

  function _readGuidsFromText(text: string, filePath: string, modinfo: anno.ModInfo)
  {
    const assetsDocument = AssetsDocument.from(text, modinfo.game, filePath, true);
    if (!assetsDocument) {
      // be quiet, this happens a lot during typing
      return;
    }
    registerAll(Object.values(assetsDocument.assets), modinfo.game, modinfo.id, filePath);
  }

  let _vanillaSymbols7 = false;
  let _vanillaSymbols8 = false;
  function _useVanillaSymbols(version?: anno.GameVersion, sourceFilePath?: string) {
    version ??= modContext.getVersion();
    if (!version) { version = anno.GameVersion.Anno7; }

    const filePath = sourceFilePath ?? modContext.get().document?.fileName;
    const source = editor.getGamePath({ filePath, version }) ?? '';
    if (_vanillaSources.get(version) !== source) {
      clearVanilla(version);
      _vanillaSources.set(version, source);
      if (version === anno.GameVersion.Anno8) { _vanillaSymbols8 = false; }
      else { _vanillaSymbols7 = false; }
    }

    if (version === anno.GameVersion.Anno8) {
      if (_vanillaSymbols8) {
        return;
      }
      if (!editor.hasGamePath({ filePath, version })) {
        return;
      }

      const vanillaPath = rda.getAssetsXml(version, filePath);
      if (!vanillaPath || !fs.existsSync(vanillaPath)) {
        logger.errorMessage(`Can't find \`${vanillaPath}\`. GUID lookup will not work properly.`);
        return;
      }

      const stat = fs.statSync(vanillaPath);
      const signature = JSON.stringify([1, vanillaPath, stat.size, stat.mtimeMs, stat.ctimeMs]);
      const cachePath = _storagePath ? path.join(_storagePath, 'symbols', createHash('sha256').update(source).digest('hex') + '.json') : undefined;
      if (cachePath) {
        try {
          const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
          if (cached.signature === signature && Array.isArray(cached.assets)
              && cached.assets.every((asset: IAsset) => typeof asset.guid === 'string')) {
            const cache = _guidCache8;
            for (const asset of cached.assets as IAsset[]) { if (!cache.get(asset.guid)?.modName) { cache.set(asset.guid, asset); } }
            _vanillaSymbols8 = true;
            return;
          }
        }
        catch { /* Missing or stale index: rebuild from the current export. */ }
      }
      const assetsDocument = AssetsDocument.from(fs.readFileSync(vanillaPath, 'utf8'), version, vanillaPath, true);
      if (!assetsDocument) {
        logger.errorMessage(`Can't parse \`${vanillaPath}\`. GUID lookup will not work properly.`);
        return;
      }

      for (var guid of Object.keys(assetsDocument.assets)) {
        assetsDocument.assets[guid].location = undefined;
      }

      const assets = Object.values(assetsDocument.assets);
      for (const asset of assets) { if (!_guidCache8.get(asset.guid)?.modName) { _guidCache8.set(asset.guid, asset); } }
      _vanillaSymbols8 = true;
      if (cachePath) {
        try {
          fs.mkdirSync(path.dirname(cachePath), { recursive: true });
          const temporary = cachePath + '.tmp';
          fs.writeFileSync(temporary, JSON.stringify({ signature, assets }));
          fs.renameSync(temporary, cachePath);
        }
        catch { /* Completion still works if the persistent index cannot be written. */ }
      }
    }
    else if (version === anno.GameVersion.Anno7) {
      if (_vanillaSymbols7) {
        return;
      }
      const assetsByGuid: { [index: string]: IAsset } = JSON.parse(fs.readFileSync(path.join(_generatedPath, 'assets.json'), { encoding: 'utf8' }));

      const cache = _guidCache7;
      for (var guid in assetsByGuid) {
        const asset = assetsByGuid[guid];
        asset.guid = guid;
        if (!cache.get(guid)?.modName) { cache.set(guid, asset); }
      }
      _vanillaSymbols7 = true;
    }
  }
}
