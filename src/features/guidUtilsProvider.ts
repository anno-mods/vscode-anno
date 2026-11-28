import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

import { GuidCounter } from './guidCounter';
import * as xml from '../anno/xml';
import { ModRegistry } from '../data/modRegistry';
import { SymbolRegistry } from '../data/symbols';
import { getAssetMetadata } from '../data/assetMetadata';
import { contextForNode, resolveAssetContext } from '../languages/xml/assetContext';
import { isReference, resolvedFieldForContext } from '../languages/xml/assetRules';
import * as editor from '../editor';
import * as editorFormats from '../editor/formats';
import * as text from '../editor/text';
import { AssetsTocProvider } from '../languages/xml/outline';
import * as analyzer from '../languages/xml/analyzer';
import { AllGuidCompletionItems, GuidCompletionItems } from './guidCompletionItems';

function resolveGuidRange(guid: string) {
  const vanilla = _guidRanges || {};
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
    result.push(`${entry.name}'s GUID range. See [github.com/anno-mods/GuidRanges](https://github.com/anno-mods/GuidRanges)`);
  }
  return result;
}

function resolveSafeRange(guid: string) {
  const vanilla = _guidRanges || {};
  const guidNumber = parseInt(guid);
  const addYourRange = 'add your range at [github.com/anno-mods/GuidRanges](https://github.com/anno-mods/GuidRanges)';
  if (guidNumber >= vanilla.safe.start && guidNumber < vanilla.safe.end) {
    return [ `Is safe for your own assets. Remember to ${addYourRange}.` ];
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

function findKeywordBeforePosition(document: vscode.TextDocument, position: vscode.Position) {
  const result = text.getAutoCompletePath(document, position);

  if (!result.tag) {
    return undefined;
  }

  return {
    name: result?.tag,
    path: result?.path,
    type: result.path?.startsWith('XPath') ? 'xpath' : 'tag'
  };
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

function getGuidAt(line: string, position: number) {
  let valueEnd = line.length;
  for (let i = position; i < line.length; i++) {
    const codeValue = line.charCodeAt(i);
    if (codeValue < 48 || codeValue > 57) {
      valueEnd = i;
      break;
    }
  }
  let valueBegin = 0;
  for (let i = position; i >= 0; i--) {
    const codeValue = line.charCodeAt(i);
    if (codeValue < 48 || codeValue > 57) {
      valueBegin = i + 1;
      break;
    }
  }
  if (valueBegin >= valueEnd) {
    return undefined;
  }

  const linePrefix = line.substr(0, valueBegin);
  const match = linePrefix.match(/[\s'"<\[](\w+)\s*(=\s*['"]!?@?(\s*\d+\s*,\s*)*|>\s*)$/);
  if (!match) {
    return undefined;
  }

  return {
    name: match[1],
    text: line.substr(valueBegin, valueEnd - valueBegin)
  };
}

let _guidRanges: { safe: { start: number, end: number }, ranges: { name: string, start: number, end: number }[] };
async function loadGuidRanges(context: vscode.ExtensionContext) {
  if (!_guidRanges) {
    const assetPath = context.asAbsolutePath('./generated/guidranges.json');
    _guidRanges = JSON.parse(fs.readFileSync(assetPath, { encoding: 'utf8' }));
  }
  return _guidRanges;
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

let _customCompletionItems: GuidCompletionItems | undefined = undefined;
export function refreshCustomAssets(document: vscode.TextDocument | undefined): void {
  if (!document || !editorFormats.isAnnoXml(document)
    || document.uri.scheme === 'annoasset'
    || document.uri.scheme === 'annodiff') {
    // _customAssets = undefined;
    // _customCompletionItems = undefined;
    return;
  }

  // Don't clear completion items anymore
  // _customCompletionItems = new GuidCompletionItems();

  const mod = ModRegistry.findMod(document.fileName);
  if (!mod) {
    return;
  }

  ModRegistry.use(vscode.workspace.getWorkspaceFolder(document.uri)?.uri?.fsPath, true);
  ModRegistry.use(editor.getModsFolder({ filePath: document.uri.fsPath, version: mod.game }));

  if (!_customCompletionItems) {
    _customCompletionItems = new GuidCompletionItems();
  }
  // SymbolRegistry.setCompletionItems(_customCompletionItems);

  const dependencies = mod.getAllDependencies();
  const dependencyMods = [];
  for (const dependency of dependencies) {
    const dependencyModinfo = ModRegistry.get(dependency);
    if (dependencyModinfo) {
      dependencyMods.push(dependencyModinfo);
      SymbolRegistry.scanFolder(dependencyModinfo, undefined, document.uri.fsPath);
      watchModFolder(dependencyModinfo.path);
    }
  }
  SymbolRegistry.scanFolder(mod, document.uri.fsPath, document.uri.fsPath);
  SymbolRegistry.setModContext(mod, dependencyMods, document.uri.fsPath);
  watchModFolder(mod.path);

  const text = document.getText();
  SymbolRegistry.scanText(mod, text, document.uri.fsPath);
}

let watchModFolder: (folder: string) => void = () => {};

function subscribeToDocumentChanges(context: vscode.ExtensionContext): void {
  const watched = new Set<string>();
  watchModFolder = folder => {
    if (watched.has(folder)) { return; }
    watched.add(folder);
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, xml.ASSETS_FILENAME_PATTERN_STRICT));
    context.subscriptions.push(watcher,
      watcher.onDidCreate(uri => SymbolRegistry.refreshFile(uri.fsPath)),
      watcher.onDidChange(uri => SymbolRegistry.refreshFile(uri.fsPath)),
      watcher.onDidDelete(uri => SymbolRegistry.removeFile(uri.fsPath)));
  };
  if (vscode.window.activeTextEditor) { refreshCustomAssets(vscode.window.activeTextEditor.document); }
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(editor => { if (editor) { refreshCustomAssets(editor.document); } }),
    vscode.workspace.onDidChangeTextDocument(event => refreshCustomAssets(event.document)),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (/^modinfo\.jsonc?$/i.test(path.basename(document.uri.fsPath))) {
        SymbolRegistry.invalidateMod(path.dirname(document.uri.fsPath));
        vscode.workspace.textDocuments.forEach(refreshCustomAssets);
        return;
      }
      SymbolRegistry.closeFile(document.uri.fsPath);
      refreshCustomAssets(document);
    }),
    vscode.workspace.onDidCloseTextDocument(document => SymbolRegistry.closeFile(document.uri.fsPath)),
    vscode.workspace.onDidDeleteFiles(event => event.files.forEach(uri => SymbolRegistry.removeFile(uri.fsPath))),
    vscode.workspace.onDidRenameFiles(event => {
      for (const file of event.files) { SymbolRegistry.removeFile(file.oldUri.fsPath); SymbolRegistry.refreshFile(file.newUri.fsPath); }
      vscode.workspace.textDocuments.forEach(refreshCustomAssets);
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (['anno.rdaFolder', 'anno.117.gamePath', 'anno.modsFolder', 'anno.117.modsFolder'].some(setting => event.affectsConfiguration(setting))) {
        vscode.workspace.textDocuments.forEach(refreshCustomAssets);
      }
    }),
    { dispose() { watched.clear(); watchModFolder = () => {}; } }
  );
}

export function registerGuidUtilsProvider(context: vscode.ExtensionContext): vscode.Disposable[] {
  AllGuidCompletionItems.load(context);
  loadGuidRanges(context);
  loadKeywordHelp(context);
  subscribeToDocumentChanges(context);

	return [
    vscode.Disposable.from(vscode.languages.registerHoverProvider({ language: 'xml', scheme: 'file', pattern: xml.ASSETS_FILENAME_PATTERN }, { provideHover })),
    vscode.Disposable.from(vscode.languages.registerHoverProvider({ language: 'anno-xml', scheme: 'file' }, { provideHover })),
    vscode.Disposable.from(vscode.languages.registerCompletionItemProvider({ language: 'xml', scheme: 'file', pattern: xml.ASSETS_FILENAME_PATTERN }, { provideCompletionItems }, '\'', '"'))
  ];
}

function provideCompletionItems(document: vscode.TextDocument, position: vscode.Position) {
  const keyword = findKeywordBeforePosition(document, position);
  if (!keyword) {
    return undefined;
  }

  const isXpath = keyword.type === 'xpath';

  if (isXpath && keyword.name !== 'Path' && keyword.name !== 'GUID' && keyword.name !== 'Content') {
    // only show for Path, GUID and Content attributes
    return undefined;
  }
  else if (!isXpath && (keyword.name === 'ModOp' || keyword.name === 'ModOps' || keyword.name === 'Include' || keyword.name === 'Group')) {
    return undefined;
  }

  // <New GUID>
  GuidCounter.use(document.uri);
  const items: vscode.CompletionItem[] = [];
  if (!isXpath) {
    // show <New GUID> only in tag scenarios
    items.push(...GuidCounter.getCompletionItems());
  }

  // ignore path in case of xpath checks and allow all templates instead
  const path = isXpath ? undefined : keyword.path;
  const useAnyTemplate = isXpath;
  const templates = useAnyTemplate ? undefined : AllGuidCompletionItems.getAllowedTemplates(keyword.name, path?.replace(/\./g, '/'));

  const version = editor.ModContext.getForDocument(document).version;
  const symbols = SymbolRegistry.all(version, document.fileName);
  for (const symbol of symbols.values()) {
    SymbolRegistry.resolveTemplate(symbol, version, document.fileName);

    if (templates && symbol.template && !templates?.has(symbol.template) &&
      !(symbol.template.indexOf('Building') >= 0 && templates.has('OrnamentalBuilding'))) {
      continue;
    }

    const item = new vscode.CompletionItem({
      label: `${symbol.english ?? symbol.name}`,
      description: `${symbol.template}: ${symbol.guid} (${symbol.name})`
    }, vscode.CompletionItemKind.Snippet);
    item.insertText = symbol.guid;
    item.kind = vscode.CompletionItemKind.Value;
    items.push(item);
  }

  return items;
}

async function provideHover(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken) {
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

  if (document.languageId === 'anno-xml') {
    const context = resolveAssetContext(document, document.offsetAt(position));
    if (context.kind === 'none') { return undefined; }
    if (context.kind === 'attribute' && !['GUID', 'Path', 'Add', 'Remove', 'Merge', 'Replace', 'Append', 'Prepend', 'Content', 'Condition'].includes(context.attributeName ?? '')) { return undefined; }
    if (context.kind !== 'attribute') {
      const metadata = await getAssetMetadata(document);
      const semantic = context.kind === 'tag' && context.node
        ? contextForNode(document, context.node, context.tree) : context;
      const field = metadata ? resolvedFieldForContext(metadata, semantic) : undefined;
      const ownGuid = semantic.propertyName === 'Standard' && semantic.fieldPath.join('/') === 'GUID';
      if (!ownGuid && (!field || !isReference(field))) { return undefined; }
    }
  }

  const value = getGuidAt(document.lineAt(position).text, position.character);
  if (!value) {
    return undefined;
  }

  const guid = value.text;
  if (guid) {
    const namedGuid = SymbolRegistry.resolve(guid, editor.ModContext.getForDocument(document).version, document.fileName);
    const templateText = namedGuid?.template ? `${namedGuid.template}: ` : '';
    let name = [ ];
    if (namedGuid) {
      if (namedGuid.english) {
        name = [ `${templateText}${namedGuid.english} (${namedGuid.name})` ];
      }
      else {
        name = [ `${templateText}${namedGuid.name}` ];
      }
    }
    else {
      name = [ `GUID ${guid} not found in the current game or loaded mods.` ];
    }
    const range = resolveGuidRange(guid);
    const safe = (namedGuid || range.length > 0) ? [] : resolveSafeRange(guid);

    return {
      contents: [ ...name, ...range, ...safe ]
    };
  }

  return undefined;
}
