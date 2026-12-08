import * as vscode from 'vscode';
import * as anno from '../../anno';
import { englishWithTemplate, IAsset } from '../../anno/xml/assets';
import { SymbolRegistry } from '../../data/symbols';
import { AssetMetadata, getAssetMetadata, onDidChangeMetadata } from '../../data/assetMetadata';
import { getForDocument } from '../../editor/modContext';
import * as editorFormats from '../../editor/formats';
import * as editor from '../../editor';
import * as logger from '../../utils/logger';
import { contextForNode, parseXml, XmlNode, XmlTree } from './assetContext';
import { referenceFieldForContext } from './referenceFields';
import { collectInfoTipEnumAnnotations } from './infotipEnums';

export interface GuidAnnotationTarget {
  start: number;
  end: number;
  guid: string;
  kind: 'reference' | 'selector' | 'asset';
  name?: string;
  template?: string;
  baseAsset?: string;
}

const integer = /^[+-]?\d+$/;
const child = (node: XmlNode, name: string) => node.children.find(candidate => candidate.name === name);
const value = (node: XmlNode | undefined) => node?.children.length ? undefined : node?.text.trim();

/** Collect semantic targets once per parsed document; tag names alone never identify references. */
export function collectGuidAnnotationTargets(document: vscode.TextDocument, metadata: AssetMetadata | undefined,
  tree: XmlTree = parseXml(document.getText())): GuidAnnotationTarget[] {
  const targets: GuidAnnotationTarget[] = [];
  const source = document.getText();
  const visit = (node: XmlNode, insideAsset = false) => {
    if (node.name === 'ModValue') { return; }
    const text = value(node);
    if (text && integer.test(text)) {
      const context = contextForNode(document, node, tree, { source });
      if (referenceFieldForContext(metadata, context)) {
        targets.push({ start: node.start, end: node.end, guid: text, kind: 'reference' });
      }
    }
    if (node.name === 'ModOp' && integer.test(node.attributes.GUID ?? '')) {
      targets.push({ start: node.start, end: node.openEnd, guid: node.attributes.GUID, kind: 'selector' });
    }
    if (node.name === 'Asset' && !insideAsset) {
      const standard = child(child(node, 'Values') ?? node, 'Standard');
      const guid = standard && value(child(standard, 'GUID'));
      if (guid && integer.test(guid)) {
        targets.push({ start: node.start, end: node.openEnd, guid, kind: 'asset', name: value(child(standard!, 'Name')),
          template: value(child(node, 'Template')), baseAsset: value(child(node, 'BaseAssetGUID')) });
      }
    }
    for (const nested of node.children) { visit(nested, insideAsset || node.name === 'Asset'); }
  };
  tree.roots.forEach(node => visit(node));
  return targets;
}

let guidDecorationType: vscode.TextEditorDecorationType | undefined;
let assetDecorationType: vscode.TextEditorDecorationType | undefined;
let disposed = false;
let revisions = new WeakMap<vscode.TextEditor, number>();
const trees = new WeakMap<vscode.TextDocument, { version: number; tree: XmlTree }>();
const sourceKey = (document: vscode.TextDocument) => {
  const version = getForDocument(document).version;
  return JSON.stringify([version, editor.getGamePath({ version, filePath: document.uri.fsPath, uri: document.uri })]);
};

export function activate(context: vscode.ExtensionContext) {
  disposed = false;
  revisions = new WeakMap();
  guidDecorationType = vscode.window.createTextEditorDecorationType({});
  assetDecorationType = vscode.window.createTextEditorDecorationType({});
  const current = () => { for (const visible of vscode.window.visibleTextEditors) { refresh(visible); } };
  let timer: NodeJS.Timeout | undefined;
  const schedule = () => { clearTimeout(timer!); timer = setTimeout(current, 100); };
  context.subscriptions.push(guidDecorationType, assetDecorationType,
    onDidChangeMetadata(current),
    SymbolRegistry.onDidChangeSymbols(schedule),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (['anno.2070.gamePath', 'anno.2070.modsFolder', 'anno.1800.gamePath', 'anno.1800.modsFolder', 'anno.rdaFolder', 'anno.117.gamePath', 'anno.modsFolder', 'anno.117.modsFolder'].some(setting => event.affectsConfiguration(setting))) { current(); }
    }),
    { dispose() { disposed = true; clearTimeout(timer!); revisions = new WeakMap(); } });
}

/** Async metadata must never apply stale annotations after an edit or source change. */
export function refresh(editor: vscode.TextEditor): void {
  if (disposed || !guidDecorationType || !assetDecorationType || !editorFormats.isAnnoXml(editor.document)) { return; }
  const revision = (revisions.get(editor) ?? 0) + 1;
  revisions.set(editor, revision);
  const document = editor.document, version = document.version, source = sourceKey(document);
  void (async () => {
    const [metadata] = await Promise.all([getAssetMetadata(document), SymbolRegistry.ensureLoaded(getForDocument(document).version, document.fileName)]);
    if (disposed || document.isClosed || version !== document.version || revisions.get(editor) !== revision || sourceKey(document) !== source) { return; }
    let cached = trees.get(document);
    if (cached?.version !== version) { cached = { version, tree: parseXml(document.getText()) }; trees.set(document, cached); }
    const targets = collectGuidAnnotationTargets(document, metadata, cached.tree);
    const context = getForDocument(document), game = context.version;
    if (game === anno.GameVersion.Auto) {
      editor.setDecorations(guidDecorationType!, []); editor.setDecorations(assetDecorationType!, []); return;
    }
    const ownMod = context.modinfo?.id;
    const references: vscode.DecorationOptions[] = [], assets: vscode.DecorationOptions[] = [];
    if (game === anno.GameVersion.Anno7) {
      for (const target of collectInfoTipEnumAnnotations(document, cached.tree)) {
        references.push({ range: new vscode.Range(document.positionAt(target.start), document.positionAt(target.end)),
          renderOptions: { after: { contentText: target.name, color: new vscode.ThemeColor('editorCodeLens.foreground'), margin: '15px' } } });
      }
    }
    for (const target of targets) {
      let text: string;
      if (target.kind !== 'asset' && target.guid === '0') { text = '(no target)'; }
      else if (target.kind !== 'asset' && target.guid === '-1') { text = '(not set)'; }
      else {
        let symbol: IAsset | undefined;
        if (target.kind === 'asset' && target.name && target.template) {
          symbol = { guid: target.guid, name: target.name, template: target.template, modName: ownMod };
        } else {
          symbol = SymbolRegistry.resolve(target.guid, game, document.fileName);
          if (target.kind === 'asset') {
            symbol = { ...symbol, guid: target.guid, name: target.name ?? symbol?.name,
              template: target.template ?? symbol?.template ?? (target.baseAsset ? SymbolRegistry.resolve(target.baseAsset, game, document.fileName)?.template : undefined) };
          }
        }
        text = symbol ? englishWithTemplate(symbol, ownMod)
          : SymbolRegistry.isVanillaLoaded(game, document.fileName) ? '(unknown GUID)' : '';
      }
      if (!text) { continue; }
      const decoration: vscode.DecorationOptions = {
        range: new vscode.Range(document.positionAt(target.start), document.positionAt(target.end)),
        renderOptions: { after: { contentText: text, color: new vscode.ThemeColor('editorCodeLens.foreground'), margin: '15px' } }
      };
      (target.kind === 'asset' ? assets : references).push(decoration);
    }
    if (disposed || document.isClosed || version !== document.version || revisions.get(editor) !== revision || sourceKey(document) !== source) { return; }
    editor.setDecorations(guidDecorationType!, references);
    editor.setDecorations(assetDecorationType!, assets);
  })().catch(error => logger.warn(`Cannot update GUID annotations for ${document.fileName}: ${error}`));
}
