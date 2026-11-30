import * as vscode from 'vscode';
import { createHash } from 'crypto';
import { IAsset } from '../../anno/xml';
import { SymbolRegistry } from '../../data/symbols';
import { getForDocument } from '../../editor/modContext';
import * as editor from '../../editor';

export const searchAllAssetsCommand = 'anno-modding-tools.searchAllAssets';
const limit = 200;
interface Target { document: vscode.TextDocument; fingerprint: string; sourceKey: string; range: vscode.Range; created: number; }
interface AssetPick extends vscode.QuickPickItem { guid: string; }
const targets = new Map<string, Target>();
let sequence = 0;
const fingerprint = (document: vscode.TextDocument) => createHash('sha256').update(document.getText()).digest('hex');
const sourceKey = (document: vscode.TextDocument) => {
  const version = getForDocument(document).version;
  return JSON.stringify([version, editor.getGamePath({ version, filePath: document.fileName, uri: document.uri })]);
};

/** Allocate UI rows only for the displayed search results, never for the whole GUID index. */
export function searchAssetRows(symbols: Map<string, IAsset>, value: string, maximum = limit): AssetPick[] {
  const terms = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const exact = symbols.get(value.trim());
  const row = (asset: IAsset): AssetPick => ({ label: asset.english || asset.name || asset.guid,
    description: `${asset.guid}${asset.template ? ` (${asset.template})` : ''}`,
    detail: asset.modName ? `Mod: ${asset.modName}` : undefined, guid: asset.guid });
  const result: AssetPick[] = exact ? [row(exact)] : [];
  for (const asset of symbols.values()) {
    if (asset === exact) { continue; }
    if (terms.length) {
      const text = `${asset.guid} ${asset.english ?? ''} ${asset.name ?? ''} ${asset.template ?? ''} ${asset.modName ?? ''}`.toLowerCase();
      if (!terms.every(term => text.includes(term))) { continue; }
    }
    result.push(row(asset));
    if (result.length >= maximum) { break; }
  }
  return result;
}

export function createSearchAllCompletionItem(document: vscode.TextDocument, position: vscode.Position,
  range: vscode.Range, excludedCount: number): vscode.CompletionItem {
  const key = `${Date.now()}:${++sequence}`;
  for (const [previous, target] of targets) { if (target.document === document) { targets.delete(previous); } }
  targets.set(key, { document, fingerprint: fingerprint(document), sourceKey: sourceKey(document), range, created: Date.now() });
  while (targets.size > 16) { targets.delete(targets.keys().next().value!); }
  const item = new vscode.CompletionItem('Search all assets…', vscode.CompletionItemKind.Event);
  item.detail = `Search the current game and loaded mods, including ${excludedCount} other assets.`;
  // Accepting this command must not erase the prefix/value before opening the picker.
  item.range = new vscode.Range(position, position);
  item.insertText = '';
  const prefix = document.getText(new vscode.Range(range.start, position));
  item.filterText = prefix || 'Search all assets';
  item.sortText = '\uffff';
  item.command = { command: searchAllAssetsCommand, title: 'Search all assets', arguments: [key] };
  return item;
}

function unchanged(target: Target): boolean {
  return !target.document.isClosed && fingerprint(target.document) === target.fingerprint;
}

/** Completion acceptance can increment the version for a no-op edit; compare the entire snapshot instead. */
export async function searchAllAssets(key?: string): Promise<void> {
  let target: Target | undefined;
  if (key !== undefined) {
    target = targets.get(key);
    targets.delete(key);
  } else {
    // This is explicit user intent, so lookup is available even in an unknown
    // field. Automatic completion still requires a declared reference field.
    const active = vscode.window.activeTextEditor;
    if (!active || active.document.uri.scheme !== 'file' || !getForDocument(active.document).version) { return; }
    const range = active.selection.isEmpty ? active.document.getWordRangeAtPosition(active.selection.active)
      ?? new vscode.Range(active.selection.active, active.selection.active) : new vscode.Range(active.selection.start, active.selection.end);
    target = { document: active.document, fingerprint: fingerprint(active.document), sourceKey: sourceKey(active.document), range, created: Date.now() };
  }
  if (!target || Date.now() - target.created > 120000 || !unchanged(target) || sourceKey(target.document) !== target.sourceKey) { return; }
  const version = getForDocument(target.document).version;
  await SymbolRegistry.ensureLoaded(version, target.document.fileName);
  if (!unchanged(target) || sourceKey(target.document) !== target.sourceKey) { return; }
  const symbols = SymbolRegistry.all(version, target.document.fileName);
  const picker = vscode.window.createQuickPick<AssetPick>();
  picker.title = 'Search all assets';
  picker.placeholder = 'Search by GUID, name, template, or mod. Type to narrow the first 200 results.';
  picker.matchOnDescription = true;
  picker.matchOnDetail = true;
  picker.items = searchAssetRows(symbols, '');
  const disposables: vscode.Disposable[] = [];
  try {
    const selected = await new Promise<AssetPick | undefined>(resolve => {
      let settled = false;
      const finish = (value?: AssetPick) => { if (!settled) { settled = true; resolve(value); } };
      disposables.push(picker.onDidChangeValue(value => { picker.items = searchAssetRows(symbols, value); }),
        picker.onDidAccept(() => finish(picker.selectedItems[0])), picker.onDidHide(() => finish()));
      picker.show();
    });
    if (!selected || !unchanged(target) || sourceKey(target.document) !== target.sourceKey) { return; }
    // Source or dependency updates may have removed a result while the picker was open.
    if (!SymbolRegistry.all(getForDocument(target.document).version, target.document.fileName).has(selected.guid)) { return; }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(target.document.uri, target.range, selected.guid);
    await vscode.workspace.applyEdit(edit);
  } finally {
    disposables.forEach(disposable => disposable.dispose());
    picker.dispose();
  }
}

export function registerSearchAllAssets(context: vscode.ExtensionContext) {
  context.subscriptions.push(vscode.commands.registerCommand(searchAllAssetsCommand, searchAllAssets),
    { dispose() { targets.clear(); } });
}
