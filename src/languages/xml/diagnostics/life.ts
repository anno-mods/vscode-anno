import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { performance } from 'perf_hooks';
import * as logger from '../../../utils/logger';

import * as anno from '../../../anno';
import * as rda from '../../../data/rda';
import * as editor from '../../../editor';
import * as annomod from '../../../tools/annomod';
import * as editorFormats from '../../../editor/formats';

export const GAME_PATH_117 = 'anno.117.gamePath';
export const GAME_PATH_1800 = 'anno.rdaFolder';

const performanceDecorationType = vscode.window.createTextEditorDecorationType({});
export const diagnosticsCollection = vscode.languages.createDiagnosticCollection('anno-life');
let firstValidation = true;

export function clear(uri: vscode.Uri) {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.uri.toString() === uri.toString()) {
    editor.setDecorations(performanceDecorationType, []);
  }
  diagnosticsCollection.delete(uri);
}

export function refresh(context: vscode.ExtensionContext, doc: vscode.TextDocument) {
  const trace = firstValidation;
  firstValidation = false;
  const started = performance.now();
  let previous = started;
  const phases: string[] = [];
  const mark = (phase: string) => {
    const now = performance.now();
    phases.push(`${phase}=${Math.round(now - previous)}ms`);
    previous = now;
  };
  const result: vscode.Diagnostic[] = [];
  const decorations = runLiveValidation(context, doc, result, trace ? mark : undefined);

  if (vscode.window.activeTextEditor?.document === doc) {
    vscode.window.activeTextEditor?.setDecorations(performanceDecorationType, decorations);
  }

  diagnosticsCollection.set(doc.uri, result);
  if (trace) {
    mark('publish');
    logger.log(`[startup] First live validation: ${Math.round(performance.now() - started)}ms (${phases.join(', ')}); submitted ${decorations.length} performance labels.`);
  }
}

function runLiveValidation(context: vscode.ExtensionContext, doc: vscode.TextDocument,
  result: vscode.Diagnostic[], mark?: (phase: string) => void): vscode.DecorationOptions[] {

  const decorations: vscode.DecorationOptions[] = [];

  let modPath = anno.findModRoot(doc.fileName);
  let mainAssetsXml = editorFormats.isAssetsXml(doc) ? anno.getAssetsXmlPath(modPath) : doc.fileName;
  if (!mainAssetsXml || !modPath) {
    modPath = path.dirname(doc.fileName);
    mainAssetsXml = doc.fileName;
  }

  const version = anno.ModInfo.readVersion(modPath);
  const modsFolder: string | undefined = editor.getModsFolder({ filePath: doc.uri.fsPath, version });
  const config = vscode.workspace.getConfiguration('anno', doc.uri);
  const warningThreshold: number = config.get('liveModopAnalysis.warningThreshold') ?? 0;
  const editingFile = path.relative(modPath, doc.fileName);

  if (!editor.hasGamePath({ uri: doc.uri, version })) {
    const diagnostic = new vscode.Diagnostic(doc.lineAt(0).range,
      `Path \`anno.${editor.getGamePathSetting({ uri: doc.uri, version })}\` is not configured. Please check your settings.`,
      vscode.DiagnosticSeverity.Warning);
    diagnostic.code = version === anno.GameVersion.Anno8 ? GAME_PATH_117 : GAME_PATH_1800;
    diagnostic.source = 'anno';
    result.push(diagnostic);
    return [];
  }

  mark?.('context');
  const vanillaXml = rda.getPatchTarget(mainAssetsXml, version, modPath);
  mark?.('resolve/extract target');
  if (!vanillaXml || !fs.existsSync(vanillaXml)) {
    const diagnostic = new vscode.Diagnostic(doc.lineAt(0).range,
      `Patch target not found. Please check your gamePath / rdaFolder settings and content.\n${vanillaXml}`,
      vscode.DiagnosticSeverity.Warning);
    diagnostic.code = version === anno.GameVersion.Anno8 ? GAME_PATH_117 : GAME_PATH_1800;
    diagnostic.source = 'anno';
    result.push(diagnostic);
    return [];
  }

  const issues = annomod.fetchIssues(vanillaXml, modPath, mainAssetsXml, editingFile,
    doc.getText(), modsFolder);
  mark?.('native validation including dependency setup');
  if (issues && issues.length > 0) {
    const color = new vscode.ThemeColor('editorCodeLens.foreground');
    const colorWarning = new vscode.ThemeColor('editorWarning.foreground');

    for (const issue of issues.reverse()) {
      const line = doc.lineAt(issue.line);
      const range = new vscode.Range(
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

        const diagnostic = new vscode.Diagnostic(range, issue.message,
          warning ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
        diagnostic.source = 'anno';
        result.push(diagnostic);
      }
    }
  }

  return decorations;
}
