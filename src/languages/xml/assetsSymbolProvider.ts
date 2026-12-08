import * as vscode from 'vscode';

import * as anno from '../../anno';
import { ASSETS_FILENAME_PATTERN, guidNamed, IAsset } from '../../anno/xml';
import * as rda from '../../data/rda';
import * as editorFormats from '../../editor/formats';
import * as modContext from '../../editor/modContext';
import * as annomod from '../../tools/annomod';
import { SymbolRegistry } from '../../data/symbols';

const vanillaAssetContentProvider = new (class implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): string {

    const version = uri.scheme === 'annoasset5' ? anno.GameVersion.Anno5 : uri.scheme === 'annoasset8' ? anno.GameVersion.Anno8 : anno.GameVersion.Anno7;
    const vanillaPath = version === anno.GameVersion.Anno5 && uri.query ? rda.getTarget(uri.query, version) : rda.getAssetsXml(version);
    if (!vanillaPath) {
      const msg = `assets.xml not found`;
      vscode.window.showErrorMessage(msg);
      throw msg;
    }

    const match = /(\d+)/g.exec(uri.fsPath);
    if (!match) {
      const msg = `GUID not found`;
      vscode.window.showErrorMessage(msg);
      throw msg;
    }
    const guid = match[0];

    return annomod.show(guid, vanillaPath, version);
  }
})();

const infotipContentProvider = new (class implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): string {
    const version = uri.scheme === 'annoinfotip8' ? anno.GameVersion.Anno8 : anno.GameVersion.Anno7;
    const vanillaPath = rda.getPatchTarget('data/infotips/export.bin', version);
    if (!vanillaPath) {
      const msg = `InfoTips file 'export.bin' not found`;
      vscode.window.showErrorMessage(msg);
      throw msg;
    }

    const match = /(\d+)/g.exec(uri.fsPath);
    if (!match) {
      const msg = `GUID not found in InfoTips file`;
      vscode.window.showErrorMessage(msg);
      throw msg;
    }
    const guid = match[0];

    return annomod.show(guid, vanillaPath, version);
  }
})();

function getLocationFromSymbol(symbol: IAsset, version: anno.GameVersion) {
  if (symbol.location) {
    return new vscode.Location(vscode.Uri.file(symbol.location.filePath), new vscode.Position(symbol.location.line, 0));
  }
  else if (symbol.template === 'InfoTip') {
    const versionNumber = version.toString();
    return new vscode.Location(vscode.Uri.from({ scheme: "annoinfotip" + versionNumber, path: guidNamed(symbol) }), new vscode.Position(0, 0));
  }
  else {
    const versionNumber = version.toString();
    return new vscode.Location(vscode.Uri.from({ scheme: "annoasset" + versionNumber, path: guidNamed(symbol), query: symbol.vanillaFile }), new vscode.Position(0, 0));
  }
}

export class WorkspaceSymbolProvider implements vscode.WorkspaceSymbolProvider {
  public async provideWorkspaceSymbols(search: string, token: vscode.CancellationToken): Promise<vscode.SymbolInformation[]> {
    const version = modContext.getVersion();
    const sourceFilePath = modContext.get().document?.fileName;
    if (!version) {
      return [];
    }

    await SymbolRegistry.ensureLoaded(version, sourceFilePath, token);
    if (token.isCancellationRequested) { return []; }
    const matchingSymbols = SymbolRegistry.all(version, sourceFilePath);
    let result: vscode.SymbolInformation[] = [];

    for (const [_, symbol] of matchingSymbols) {
      SymbolRegistry.resolveTemplate(symbol, version, sourceFilePath);

      result.push(
        new vscode.SymbolInformation(
          (symbol.english ?? symbol.name ?? symbol.guid) + (symbol.template ? ` (${symbol.template})` : ''),
          vscode.SymbolKind.Class,
          symbol.modName ?? 'vanilla',
          getLocationFromSymbol(symbol, version))
      );
    }

    return result;
  }
}

export class DefinitionProvider implements vscode.DefinitionProvider {
  public async provideDefinition(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken): Promise<vscode.Definition | vscode.LocationLink[] | undefined> {
    if (!editorFormats.isAnnoXml(document)) {
      return;
    }

    const regex = /[-.:A-Z_a-z0-9]+/i;
    const word = document.getWordRangeAtPosition(position, regex);
    if (!word) {
      // not a valid word pattern
      return undefined;
    }
    const text = document.getText(word);
    const documentVersion = document.version;

    const version = modContext.getForDocument(document).version;
    await SymbolRegistry.ensureLoaded(version, document.fileName, token);
    if (token.isCancellationRequested || document.isClosed || document.version !== documentVersion) { return undefined; }
    const asset = SymbolRegistry.resolve(text, version, document.fileName);

    if (asset && asset.location) {
      return new vscode.Location(vscode.Uri.file(asset.location.filePath), new vscode.Position(asset.location.line, 0));
    }
    else if (asset) {
      return getLocationFromSymbol(asset, version);
    }

    return undefined;
  }
}

export function activate(context: vscode.ExtensionContext) {
    const selector: vscode.DocumentSelector = [
      { language: 'anno-xml', scheme: 'file' },
      { language: 'xml', scheme: 'file', pattern: ASSETS_FILENAME_PATTERN },
      { language: 'anno-xml', scheme: 'annoasset5' },
      { language: 'anno-xml', scheme: 'annoasset8' },
      { language: 'anno-xml', scheme: 'annoasset7' },
      { language: 'anno-xml', scheme: 'annodiff' }
    ];

  context.subscriptions.push(
    vscode.Disposable.from(
      vscode.languages.registerWorkspaceSymbolProvider(
        new WorkspaceSymbolProvider())));
  context.subscriptions.push(
    vscode.Disposable.from(
      vscode.languages.registerDefinitionProvider(
        selector,
        new DefinitionProvider())));

  vscode.workspace.registerTextDocumentContentProvider("annoasset5", vanillaAssetContentProvider);
  vscode.workspace.registerTextDocumentContentProvider("annoasset7", vanillaAssetContentProvider);
  vscode.workspace.registerTextDocumentContentProvider("annoasset8", vanillaAssetContentProvider);

  vscode.workspace.registerTextDocumentContentProvider("annoinfotip7", infotipContentProvider);
  vscode.workspace.registerTextDocumentContentProvider("annoinfotip8", infotipContentProvider);

  modContext.onCheckDocumentContext(document => {
    if (document.uri.scheme.startsWith('annoasset') || document.uri.scheme.startsWith('annoinfotip')) {
      const version = document.uri.scheme === 'annoasset5' ? anno.GameVersion.Anno5 : /8$/.test(document.uri.scheme) ? anno.GameVersion.Anno8 : anno.GameVersion.Anno7;
      return new modContext.ModContext(document, version);
    }
  });
  modContext.onDidChangeActiveTextEditor(context => {
    const document = context.document;
    if ((document?.uri.scheme.startsWith('annoasset') || document?.uri.scheme.startsWith('annoinfotip')) && document.languageId !== 'anno-xml') {
      void vscode.languages.setTextDocumentLanguage(document, 'anno-xml');
    }
  });
}
