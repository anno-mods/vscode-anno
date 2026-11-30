import * as vscode from 'vscode';
import { GameVersion } from '../../anno';
import { patchPathWarning } from '../../anno/paths';

export function checkFilePaths(doc: vscode.TextDocument, version: GameVersion) {
  const warning = patchPathWarning(doc.fileName, version);
  return warning ? [new vscode.Diagnostic(doc.lineAt(0).range, warning, vscode.DiagnosticSeverity.Error)] : [];
}
