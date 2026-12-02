import * as fs from 'fs';
import { describeGameTarget } from '../../../tools/gameTarget';
import * as path from 'path';
import * as vscode from 'vscode';

import * as anno from '../../../anno';
import * as rda from '../../../data/rda';
import * as editor from '../../../editor';
import * as annomod from '../../../tools/annomod';
import * as editorFormats from '../../../editor/formats';

export const GAME_PATH_117 = 'anno.117.gamePath';
export const GAME_PATH_1800 = 'anno.1800.gamePath';
export const GAME_PATH_2070 = 'anno.2070.gamePath';

const pending = new Map<string, vscode.CancellationTokenSource>();

const performanceDecorationType = vscode.window.createTextEditorDecorationType({});
export const diagnosticsCollection = vscode.languages.createDiagnosticCollection('anno-life');

export function clear(uri: vscode.Uri) {
  pending.get(uri.toString())?.cancel();
  pending.get(uri.toString())?.dispose();
  pending.delete(uri.toString());
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.uri.toString() === uri.toString()) {
    editor.setDecorations(performanceDecorationType, []);
  }
  diagnosticsCollection.delete(uri);
}

export async function refresh(context: vscode.ExtensionContext, doc: vscode.TextDocument): Promise<void> {
  const key = doc.uri.toString();
  pending.get(key)?.cancel();
  pending.get(key)?.dispose();
  const source = new vscode.CancellationTokenSource();
  pending.set(key, source);
  const version = doc.version;
  try {
    const result: vscode.Diagnostic[] = [];
    const decorations = await runLiveValidation(context, doc, result, source.token);
    if (source.token.isCancellationRequested || doc.isClosed || doc.version !== version || pending.get(key) !== source) { return; }
    if (vscode.window.activeTextEditor?.document === doc) {
      vscode.window.activeTextEditor.setDecorations(performanceDecorationType, decorations);
    }
    diagnosticsCollection.set(doc.uri, result);
  } finally {
    if (pending.get(key) === source) { pending.delete(key); }
    source.dispose();
  }
}

async function runLiveValidation(context: vscode.ExtensionContext, doc: vscode.TextDocument,
  result: vscode.Diagnostic[], cancellation: vscode.CancellationToken): Promise<vscode.DecorationOptions[]> {

  const decorations: vscode.DecorationOptions[] = [];
  const documentVersion = doc.version;

  let modPath = anno.findModRoot(doc.fileName);
  let version = anno.ModInfo.readVersion(modPath);
  let mainAssetsXml = editorFormats.isAssetsXml(doc) ? anno.getAssetsXmlPath(modPath, version) : doc.fileName;
  if (!mainAssetsXml || !modPath) {
    modPath = path.dirname(doc.fileName);
    mainAssetsXml = doc.fileName;
    version = anno.ModInfo.readVersion(modPath);
  }

  const modsFolder: string | undefined = editor.getModsFolder({ filePath: doc.uri.fsPath, version });
  const config = vscode.workspace.getConfiguration('anno', doc.uri);
  const warningThreshold: number = config.get('liveModopAnalysis.warningThreshold') ?? 0;
  const editingFile = path.relative(modPath, doc.fileName);

  if (!editor.hasGamePath({ uri: doc.uri, version })) {
    const diagnostic = new vscode.Diagnostic(doc.lineAt(0).range,
      `Path \`anno.${editor.getGamePathSetting({ uri: doc.uri, version })}\` is not configured. Please check your settings.`,
      vscode.DiagnosticSeverity.Warning);
    diagnostic.code = version === anno.GameVersion.Anno5 ? GAME_PATH_2070 : version === anno.GameVersion.Anno8 ? GAME_PATH_117 : GAME_PATH_1800;
    diagnostic.source = 'anno';
    result.push(diagnostic);
    return [];
  }

  const vanillaXml = await rda.getPatchTargetAsync(mainAssetsXml, version, modPath);
  if (cancellation.isCancellationRequested || doc.isClosed || doc.version !== documentVersion) { return []; }
  if (!vanillaXml || typeof vanillaXml === 'string' && !fs.existsSync(vanillaXml)) {
    const diagnostic = new vscode.Diagnostic(doc.lineAt(0).range,
      `Patch target not found. Please check your game path settings and content.\n${describeGameTarget(vanillaXml)}`,
      vscode.DiagnosticSeverity.Warning);
    diagnostic.code = version === anno.GameVersion.Anno5 ? GAME_PATH_2070 : version === anno.GameVersion.Anno8 ? GAME_PATH_117 : GAME_PATH_1800;
    diagnostic.source = 'anno';
    result.push(diagnostic);
    return [];
  }

  const issues = await annomod.fetchIssuesAsync(vanillaXml, modPath, mainAssetsXml, editingFile,
    doc.getText(), modsFolder, cancellation);
  if (cancellation.isCancellationRequested || doc.isClosed || doc.version !== documentVersion) { return []; }
  if (issues && issues.length > 0) {
    const color = new vscode.ThemeColor('editorCodeLens.foreground');
    const colorWarning = new vscode.ThemeColor('editorWarning.foreground');

    for (const issue of issues.reverse()) {
      const line = doc.lineAt(Math.max(0, Math.min(issue.line, doc.lineCount - 1)));
      const range = issue.code === 'modop-analysis-timeout' ? line.range : new vscode.Range(
        line.range.start.translate(0, line.text.length - line.text.trimLeft().length),
        line.range.end.translate(0, -(line.text.length - line.text.trimRight().length))
      );

      if (issue.time !== undefined && !(issue.modOpType === 'Asset' && issue.time === 0)) {
        const decoration: vscode.DecorationOptions = {
          range,
          renderOptions: {
            after: {
              contentText: ` ${issue.time}ms`,
              color: (warningThreshold && issue?.time >= warningThreshold && issue.modOpType !== 'Group') ? colorWarning : color
            }
          }
        };
        decorations.push(decoration);
      }
      if (issue.time === undefined) {
        var warning: boolean = issue.message.startsWith('No matching node');
        warning ||= issue.message.startsWith('Content \"');
        warning ||= issue.code === 'modop-analysis-timeout';

        const diagnostic = new vscode.Diagnostic(range, issue.message,
          warning ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
        diagnostic.source = 'anno';
        diagnostic.code = issue.code;
        result.push(diagnostic);
      }
    }
  }

  return decorations;
}
