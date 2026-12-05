import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

import * as xml from '../anno/xml';
import { ModRegistry } from '../data/modRegistry';
import { SymbolRegistry } from '../data/symbols';
import { getAssetMetadata } from '../data/assetMetadata';
import { resolveAssetContext } from '../languages/xml/assetContext';
import { isOwnGuidContext, referenceFieldForContext, selectorGuidAtPosition } from '../languages/xml/referenceFields';
import * as editor from '../editor';
import * as editorFormats from '../editor/formats';
import { AssetsTocProvider } from '../languages/xml/outline';
import * as analyzer from '../languages/xml/analyzer';
import { provideAssetCompletionItems } from '../languages/xml/assetCompletion';
import { provideModOpCompletionItems } from '../languages/xml/autoComplete';
import * as logger from '../utils/logger';
import { GameVersion } from '../anno/gameVersion';
import { GuidRangeStore, GUID_RANGE_REFRESH_INTERVAL, GuidRangeGame } from '../data/guidRanges';
import { scanExcludeIgnores, scanExcludePatterns } from '../data/workspaceScan';

function resolveGuidRange(guid: string, game: GuidRangeGame) {
  const vanilla = _guidRanges!.get(game);
  const result = [];

  const guidNumber = parseInt(guid);

  let entry = undefined;
  for (let range of vanilla.ranges) {
    if (guidNumber >= range.start && guidNumber <= range.end) {
      entry = range;
      break;
    }
  }

  if (entry) {
    const name = entry.name.replace(/[\\`*_{}\[\]()<>!#|]/g, '\\$&');
    result.push(`${name}'s GUID range. See [github.com/anno-mods/GuidRanges](https://github.com/anno-mods/GuidRanges/blob/main/${game}/guids.md)`);
  }
  return result;
}

function resolveSafeRange(guid: string, game: GuidRangeGame) {
  const vanilla = _guidRanges!.get(game);
  const guidNumber = parseInt(guid);
  const addYourRange = `add your range at [github.com/anno-mods/GuidRanges](https://github.com/anno-mods/GuidRanges/blob/main/${game}/guids.md)`;
  if (guidNumber >= vanilla.safe.start && guidNumber <= vanilla.safe.end) {
    return [ `Within the modding GUID range; no reservation found. Remember to ${addYourRange}.` ];
  }
  else {
    return [ `⚠ Is not safe for your own assets.\n\nPlease use from 1.337.471.142 to 2.147.483.647 and ${addYourRange}.` ];
  }
}

interface IKeyword {
  name: string,
  position: number,
  type: 'tag' | 'xpath',
  parent?: IKeyword
}

function _findLastKeywordInLine(line: string, position?: number): IKeyword | undefined {
  if (!position) {
    position = line.length - 1;
  }
  const linePrefix = line.substr(0, position);

  const closingTag = linePrefix.lastIndexOf('>');
  const equalSign = linePrefix.lastIndexOf('=');
  if (closingTag === -1 && equalSign === -1) {
    return undefined;
  }
  const openingTag = linePrefix.lastIndexOf('<');
  
  const validTag = openingTag !== -1 && openingTag <= closingTag;
  const validQuote = equalSign !== -1;
  if (!validQuote && !validTag) {
    return undefined;
  }

  if (validTag && closingTag > equalSign) {
    return {
      name: linePrefix.substr(openingTag + 1, closingTag - openingTag - 1), 
      position: openingTag,
      type: 'tag'
    };
  }
  else {
    const propertyMatch = linePrefix.substring(0, equalSign).match(/\s*(\w+)\s*$/);
    if (propertyMatch) {
      return {
        name: propertyMatch[1],
        position: linePrefix.length - propertyMatch[1].length,
        type: 'xpath'
      };
    }
  }

  return undefined;
}

function findKeywordAtPosition(document: vscode.TextDocument, position: vscode.Position, assetsDocument?: xml.AssetsDocument) {
  const word = document.getWordRangeAtPosition(position);
  if (!word) {
    return undefined;
  }

  let parent = undefined;
  if (position.line > 0) {
    if (assetsDocument) {
      parent = new AssetsTocProvider(assetsDocument).getParentPath(position.line, position.character);
    }
  }

  return {
    name: document.lineAt(word.start.line).text.substr(word.start.character, word.end.character - word.start.character),
    parent
  };
}

let _guidRanges: GuidRangeStore | undefined;
function loadGuidRanges(context: vscode.ExtensionContext) {
  _guidRanges = new GuidRangeStore(path.join(context.globalStorageUri.fsPath, 'guid-ranges'), {
    ['1800']: JSON.parse(fs.readFileSync(context.asAbsolutePath('./generated/guidranges.json'), 'utf8')),
    ['117']: JSON.parse(fs.readFileSync(context.asAbsolutePath('./generated/guidranges-117.json'), 'utf8'))
  }, undefined, logger.warn);
  let active = true;
  const enabled = () => active && vscode.workspace.getConfiguration('anno').get<boolean>('guidRanges.autoUpdate', true);
  const refresh = () => { void _guidRanges!.refresh(enabled); };
  refresh();
  const timer = setInterval(refresh, GUID_RANGE_REFRESH_INTERVAL);
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('anno.guidRanges.autoUpdate')) { refresh(); }
    }),
    { dispose() { active = false; clearInterval(timer); } }
  );
}

interface IKeywordHelp {
  parent?: string,
  help: string[]
}
let _keywordHelp: { [index: string]: IKeywordHelp[] } | undefined = undefined;
async function loadKeywordHelp(context: vscode.ExtensionContext) {
  if (!_keywordHelp) {
    const assetPath = context.asAbsolutePath('./languages/keywords.json');
    const parsed = JSON.parse(fs.readFileSync(assetPath, { encoding: 'utf8' }));
    _keywordHelp = {};
    for (let entryKey of Object.keys(parsed)) {
      const entryValue = parsed[entryKey];
      if (!Array.isArray(entryValue) || entryValue.length === 0) {
        continue;
      }
      _keywordHelp[entryKey] = typeof entryValue[0] === 'string' ? [ { help: entryValue } ] : entryValue;
    }
  }

  return _keywordHelp;
}

const refreshes = new WeakMap<vscode.TextDocument, number>();
let disposed = false;

export async function refreshCustomAssets(document: vscode.TextDocument | undefined): Promise<void> {
  if (!document || !editorFormats.isAnnoXml(document)
    || document.uri.scheme === 'annoasset'
    || document.uri.scheme === 'annodiff') {
    return;
  }

  const mod = ModRegistry.findMod(document.fileName);
  if (!mod) {
    return;
  }

  const workspace = vscode.workspace.getWorkspaceFolder(document.uri)?.uri?.fsPath;
  const mods = editor.getModsFolder({ filePath: document.uri.fsPath, version: mod.game });
  const revision = (refreshes.get(document) ?? 0) + 1;
  refreshes.set(document, revision);
  // The current buffer is immediately available; workspace discovery is background work.
  SymbolRegistry.scanText(mod, document.getText(), document.uri.fsPath);
  watchManifestFolder(workspace);
  watchManifestFolder(mods);
  watchModFolder(mod.path);
  try {
    await Promise.all([ModRegistry.useAsync(workspace, true), ModRegistry.useAsync(mods)]);
    if (disposed || document.isClosed || refreshes.get(document) !== revision) { return; }
    const dependencyMods = ModRegistry.resolveDependencies(mod).mods;
    SymbolRegistry.setModContext(mod, dependencyMods, document.uri.fsPath);
    for (const dependency of dependencyMods) { watchModFolder(dependency.path); }
    await Promise.all([...dependencyMods, mod].map(dependency =>
      SymbolRegistry.scanFolderAsync(dependency, undefined, document.uri.fsPath, scanIgnores(dependency.path))));
  } catch (error) {
    logger.warn(`Cannot refresh mod symbols for ${document.fileName}: ${error}`);
  }
}

/** `anno.scanExclude` globs below a mod root, for its asset scan. */
function scanIgnores(root: string | undefined): string[] {
  const patterns = scanExcludePatterns(vscode.workspace.getConfiguration('anno').get('scanExclude'));
  const folder = root && patterns.length ? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root)) : undefined;
  return root && folder ? scanExcludeIgnores(path.relative(folder.uri.fsPath, root), patterns) : [];
}

let watchModFolder: (folder: string) => void = () => {};
let watchManifestFolder: (folder?: string) => void = () => {};

function subscribeToDocumentChanges(context: vscode.ExtensionContext): void {
  disposed = false;
  const watched = new Set<string>();
  const manifests = new Set<string>();
  const pendingManifests = new Set<string>();
  let manifestTimer: ReturnType<typeof setTimeout> | undefined;
  const manifestChanged = (filename: string) => {
    const folder = path.dirname(filename);
    let root: string;
    try { root = fs.realpathSync(folder); } catch { root = path.resolve(folder); }
    pendingManifests.add(root);
    if (manifestTimer) { clearTimeout(manifestTimer); }
    manifestTimer = setTimeout(() => {
      manifestTimer = undefined;
      let changed = false;
      for (const root of pendingManifests) {
        if (!ModRegistry.refreshMod(root)) { continue; }
        SymbolRegistry.invalidateMod(root);
        changed = true;
      }
      pendingManifests.clear();
      if (changed) { vscode.workspace.textDocuments.forEach(refreshCustomAssets); }
    }, 50);
  };
  const isManifest = (filename: string) => /^modinfo\.jsonc?$/i.test(path.basename(filename));
  watchManifestFolder = folder => {
    if (!folder?.trim()) { return; }
    try { folder = fs.realpathSync(folder); if (!fs.statSync(folder).isDirectory()) { return; } }
    catch { return; }
    if (folder === path.parse(folder).root || manifests.has(folder) || watched.has(folder)) { return; }
    manifests.add(folder);
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/modinfo.{json,jsonc}'));
    context.subscriptions.push(watcher,
      watcher.onDidCreate(uri => manifestChanged(uri.fsPath)),
      watcher.onDidChange(uri => manifestChanged(uri.fsPath)),
      watcher.onDidDelete(uri => manifestChanged(uri.fsPath)));
  };
  watchModFolder = folder => {
    if (watched.has(folder)) { return; }
    watched.add(folder);
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder,
      `{${xml.ASSETS_FILENAME_PATTERN_STRICT},**/modinfo.json,**/modinfo.jsonc}`));
    context.subscriptions.push(watcher,
      watcher.onDidCreate(uri => isManifest(uri.fsPath) ? manifestChanged(uri.fsPath) : SymbolRegistry.refreshFile(uri.fsPath)),
      watcher.onDidChange(uri => isManifest(uri.fsPath) ? manifestChanged(uri.fsPath) : SymbolRegistry.refreshFile(uri.fsPath)),
      watcher.onDidDelete(uri => isManifest(uri.fsPath) ? manifestChanged(uri.fsPath) : SymbolRegistry.removeFile(uri.fsPath)));
  };
  if (vscode.window.activeTextEditor) { refreshCustomAssets(vscode.window.activeTextEditor.document); }
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(editor => { if (editor) { refreshCustomAssets(editor.document); } }),
    vscode.workspace.onDidChangeTextDocument(event => refreshCustomAssets(event.document)),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (/^modinfo\.jsonc?$/i.test(path.basename(document.uri.fsPath))) {
        manifestChanged(document.uri.fsPath);
        return;
      }
      SymbolRegistry.closeFile(document.uri.fsPath);
      refreshCustomAssets(document);
    }),
    vscode.workspace.onDidCloseTextDocument(document => SymbolRegistry.closeFile(document.uri.fsPath)),
    vscode.workspace.onDidDeleteFiles(event => event.files.forEach(uri => isManifest(uri.fsPath) ? manifestChanged(uri.fsPath) : SymbolRegistry.removeFile(uri.fsPath))),
    vscode.workspace.onDidRenameFiles(event => {
      for (const file of event.files) {
        if (isManifest(file.oldUri.fsPath)) { manifestChanged(file.oldUri.fsPath); } else { SymbolRegistry.removeFile(file.oldUri.fsPath); }
        if (isManifest(file.newUri.fsPath)) { manifestChanged(file.newUri.fsPath); } else { SymbolRegistry.refreshFile(file.newUri.fsPath); }
      }
      vscode.workspace.textDocuments.forEach(refreshCustomAssets);
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (['anno.2070.gamePath', 'anno.2070.modsFolder', 'anno.1800.gamePath', 'anno.1800.modsFolder', 'anno.rdaFolder', 'anno.117.gamePath', 'anno.modsFolder', 'anno.117.modsFolder'].some(setting => event.affectsConfiguration(setting))) {
        vscode.workspace.textDocuments.forEach(refreshCustomAssets);
      }
    }),
    { dispose() {
      disposed = true;
      if (manifestTimer) { clearTimeout(manifestTimer); }
      pendingManifests.clear();
      watched.clear(); manifests.clear(); watchModFolder = () => {}; watchManifestFolder = () => {};
    } }
  );
}

export function registerGuidUtilsProvider(context: vscode.ExtensionContext): vscode.Disposable[] {
  loadGuidRanges(context);
  loadKeywordHelp(context);
  subscribeToDocumentChanges(context);

	return [
    vscode.Disposable.from(vscode.languages.registerHoverProvider({ language: 'xml', scheme: 'file', pattern: xml.ASSETS_FILENAME_PATTERN }, { provideHover })),
    vscode.Disposable.from(vscode.languages.registerHoverProvider({ language: 'anno-xml', scheme: 'file' }, { provideHover })),
    vscode.Disposable.from(vscode.languages.registerCompletionItemProvider({ language: 'xml', scheme: 'file', pattern: xml.ASSETS_FILENAME_PATTERN }, { provideCompletionItems }, '\'', '"'))
  ];
}

async function provideCompletionItems(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken) {
  const assetItems = await provideAssetCompletionItems(document, position, token);
  return assetItems.length || token.isCancellationRequested ? assetItems : provideModOpCompletionItems(document, position, token);
}

async function provideHover(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken) {
  const documentVersion = document.version;
  const sourceKey = () => {
    const version = editor.ModContext.getForDocument(document).version;
    return JSON.stringify([version, editor.getGamePath({ version, filePath: document.fileName, uri: document.uri })]);
  };
  const source = sourceKey();
  const staticAnalyzerResult = await analyzer.staticAnalyzer.ensure(document);

  const keyword = findKeywordAtPosition(document, position, staticAnalyzerResult.assets);
  if (keyword && _keywordHelp) {
    const keywordHelp = _keywordHelp[keyword.name];
    if (keywordHelp) {
      for (let help of keywordHelp) {
        if (!help.parent || keyword.parent?.endsWith(help.parent)) {
          return { contents: help.help };
        }
      }
    }
  }

  const context = resolveAssetContext(document, document.offsetAt(position));
  if (context.kind === 'none' || token.isCancellationRequested) { return undefined; }
  let guid: string | undefined;
  if (context.kind === 'attribute') {
    guid = selectorGuidAtPosition(document, position, context);
  } else if (context.kind === 'value' && context.node && !context.node.children.length) {
    const metadata = await getAssetMetadata(document);
    if (token.isCancellationRequested || (!isOwnGuidContext(context) && !referenceFieldForContext(metadata, context))) { return undefined; }
    const candidate = context.node.text.trim();
    if (/^[+-]?\d+$/.test(candidate)) { guid = candidate; }
  }
  if (guid) {
    if (!isOwnGuidContext(context) && guid === '0') { return { contents: ['No target (0).'] }; }
    if (!isOwnGuidContext(context) && guid === '-1') { return { contents: ['Not set (-1).'] }; }
    await SymbolRegistry.ensureLoaded(editor.ModContext.getForDocument(document).version, document.fileName, token);
    if (token.isCancellationRequested || document.isClosed || document.version !== documentVersion || sourceKey() !== source) { return undefined; }
    const namedGuid = SymbolRegistry.resolve(guid, editor.ModContext.getForDocument(document).version, document.fileName);
    const templateText = namedGuid?.template ? `${namedGuid.template}: ` : '';
    let name = [ ];
    if (namedGuid) {
      if (namedGuid.english) {
        name = [ `${templateText}${namedGuid.english} (${namedGuid.name})` ];
      }
      else {
        name = [ `${templateText}${namedGuid.name ?? namedGuid.guid}` ];
      }
    }
    else {
      name = [ `GUID ${guid} not found in the current game or loaded mods.` ];
    }
    const game = editor.ModContext.getForDocument(document).version === GameVersion.Anno8 ? '117' : '1800';
    const is2070 = editor.ModContext.getForDocument(document).version === GameVersion.Anno5;
    const range = is2070 ? [] : resolveGuidRange(guid, game);
    const safe = (is2070 || namedGuid || range.length > 0) ? [] : resolveSafeRange(guid, game);

    return {
      contents: [ ...name, ...range, ...safe ]
    };
  }

  return undefined;
}
