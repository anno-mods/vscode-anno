import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as anno from '../../anno';
import * as workspaceMods from '../../data/workspaceMods';
import { ModRegistry } from '../../data/modRegistry';
import { GamePaths } from '../../editor/gamePaths';
import { nativeGameArgument } from '../../tools/gameTarget';
import { checkMod, CheckReport } from '../../tools/check';
import * as channel from '../channel';
import { checkReportLines, checkReportSummary } from '../checkReport';

const within = (file: string, root: string) => {
  const relative = path.relative(root, file);
  return relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};

const canonicalPath = (file: string) => {
  // The native implementation also expands Windows 8.3 aliases used by temporary folders.
  try { return fs.realpathSync.native(file); } catch { return path.resolve(file); }
};

export function publishCheckReport(collection: vscode.DiagnosticCollection, root: string, report: CheckReport) {
  const checkedRoot = canonicalPath(root);
  const files = new Map<string, vscode.Diagnostic[]>();
  checkReportLines(report).forEach(line => channel.log(line));
  for (const item of report.diagnostics) {
    if (item.severity === 'info') { continue; }
    const line = Math.max(0, item.line - 1);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(line, 0, line, 1), item.message,
      item.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
    diagnostic.source = 'Annomod CLI';
    diagnostic.code = item.code;
    const file = canonicalPath(path.resolve(checkedRoot, item.file));
    const entries = files.get(file) ?? [];
    entries.push(diagnostic);
    files.set(file, entries);
  }
  // Replace only this mod's previous results, leaving other checked mods intact.
  const stale: vscode.Uri[] = [];
  collection.forEach(uri => { if (within(canonicalPath(uri.fsPath), checkedRoot)) { stale.push(uri); } });
  stale.forEach(uri => collection.delete(uri));
  files.forEach((diagnostics, file) => collection.set(vscode.Uri.file(file), diagnostics));
}

export class CheckModCommand {
  public static register(context: vscode.ExtensionContext): vscode.Disposable[] {
    const diagnostics = vscode.languages.createDiagnosticCollection('annomod-check');
    let running = false;
    return [diagnostics, vscode.commands.registerCommand('anno-modding-tools.checkMod', async (uri?: vscode.Uri) => {
      if (running) { void vscode.window.showInformationMessage('A mod check is already running.'); return; }
      running = true;
      try { await CheckModCommand.run(context, diagnostics, uri); }
      catch (error) {
        channel.error(String(error));
        void vscode.window.showErrorMessage(`Mod check failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      finally { running = false; }
    })];
  }

  public static async run(context: vscode.ExtensionContext, diagnostics: vscode.DiagnosticCollection, uri?: vscode.Uri) {
    const candidate = uri ?? vscode.window.activeTextEditor?.document.uri;
    let root = candidate?.scheme === 'file' ? anno.findModRoot(candidate.fsPath) : undefined;
    const hasMetadata = (folder: string) => ['modinfo.jsonc', 'modinfo.json'].some(name => fs.existsSync(path.join(folder, name)));
    if (!root || !hasMetadata(root)) {
      const roots = await workspaceMods.roots();
      if (!roots.length) { void vscode.window.showWarningMessage('No modinfo.json or modinfo.jsonc found in the workspace.'); return; }
      root = roots.length === 1 ? roots[0].fsPath : (await vscode.window.showQuickPick(
        roots.map(folder => ({ label: path.basename(folder.fsPath), detail: folder.fsPath })),
        { title: 'Which mod do you want to check?' }))?.detail;
    }
    if (!root) { return; }
    const modRoot = root;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking Anno mod', cancellable: true },
      async (_progress, cancellation) => {
        try {
          await workspaceMods.roots();
          const mod = anno.ModInfo.read(modRoot);
          const version = mod?.game ?? anno.ModInfo.readVersion(modRoot);
          const options = { filePath: modRoot, version };
          const modsFolder = GamePaths.getModsFolder(options);
          if (modsFolder && fs.existsSync(modsFolder)) { await ModRegistry.useAsync(modsFolder); }
          const dependencies = mod ? ModRegistry.resolveDependencies(mod).mods.map(dependency => dependency.path) : [];
          const rda = GamePaths.getGamePath(options);
          const report = await checkMod(context.asAbsolutePath('./external'), modRoot, {
            game: nativeGameArgument(version), rda: rda && fs.existsSync(rda) ? rda : undefined, mods: dependencies,
            noGuidRanges: !vscode.workspace.getConfiguration('anno', vscode.Uri.file(modRoot)).get<boolean>('guidRanges.autoUpdate', true)
          }, cancellation);
          if (cancellation.isCancellationRequested) { return; }
          publishCheckReport(diagnostics, modRoot, report);
          const summary = report.summary;
          const message = checkReportSummary(report);
          channel.log(message);
          if (report.diagnostics.some(item => item.severity !== 'info')) {
            await vscode.commands.executeCommand('workbench.actions.view.problems');
          }
          if (summary.operationalError || !summary.complete) {
            channel.show();
            void vscode.window.showWarningMessage(`${message} ${summary.operationalError ? 'The check could not finish.' : 'Some checks were skipped.'} See the Anno Modding Tools output for details.`);
          } else { void vscode.window.showInformationMessage(message); }
        } catch (error) {
          if (!cancellation.isCancellationRequested) { throw error; }
        }
      });
  }
}
