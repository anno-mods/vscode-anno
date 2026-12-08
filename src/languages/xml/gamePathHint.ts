import * as vscode from 'vscode';
import * as anno from '../../anno';
import * as editor from '../../editor';
import { getForDocument } from '../../editor/modContext';
import { isAnnoXml } from '../../editor/formats';
import { parseXml } from './assetContext';

/** One actionable setup hint per patch, without treating unavailable GUIDs as errors. */
export function provideGamePathHints(document: vscode.TextDocument, range: vscode.Range): vscode.InlayHint[] {
  if (document.uri.scheme !== 'file' || !isAnnoXml(document)) { return []; }
  const { version } = getForDocument(document);
  if (![anno.GameVersion.Anno5, anno.GameVersion.Anno7, anno.GameVersion.Anno8].includes(version)
      || editor.getGamePath({ version, uri: document.uri })?.trim()) { return []; }
  const root = parseXml(document.getText()).roots.find(node => node.name === 'ModOps');
  if (!root || document.getText().slice(root.openEnd - 1, root.openEnd) !== '>') { return []; }
  const position = document.positionAt(root.openEnd);
  if (!range.contains(position)) { return []; }
  const label = new vscode.InlayHintLabelPart(`Configure ${anno.gameVersionName(version)} game path...`);
  label.command = { command: 'anno-modding-tools.configureGamePath', title: label.value, arguments: [version, document.uri] };
  label.tooltip = 'Select your game installation, a folder containing .rda archives, or extracted game data to enable game-data features.';
  const hint = new vscode.InlayHint(position, [new vscode.InlayHintLabelPart('\u00a0'), label]);
  hint.paddingLeft = true;
  return [hint];
}

export function activate(context: vscode.ExtensionContext) {
  const changed = new vscode.EventEmitter<void>();
  context.subscriptions.push(changed,
    vscode.languages.registerInlayHintsProvider([{ language: 'anno-xml', scheme: 'file' }, { language: 'xml', scheme: 'file' }], {
      onDidChangeInlayHints: changed.event,
      provideInlayHints: provideGamePathHints
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (['anno.1800.gamePath', 'anno.rdaFolder', 'anno.117.gamePath', 'anno.2070.gamePath'].some(key => event.affectsConfiguration(key))) {
        changed.fire();
      }
    }),
    // A manifest edit can change the game associated with an already open XML file.
    vscode.workspace.onDidSaveTextDocument(document => {
      if (/[/\\]modinfo\.jsonc?$/i.test(document.fileName)) { changed.fire(); }
    }));
}
