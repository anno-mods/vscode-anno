import * as vscode from 'vscode';
import * as path from 'path';
import * as glob from 'glob';

import * as channel from '../channel';
import * as anno from '../../anno';
import { ModBuilder } from '../../builder';
import * as editor from '../../editor';

export class DeployCommand {
  context: vscode.ExtensionContext;

	public static register(context: vscode.ExtensionContext): vscode.Disposable[] {
    const disposable = [
      vscode.commands.registerCommand('anno-modding-tools.buildMod', async (fileUri) => {
        if (fileUri && fileUri.scheme !== 'file') { return; }
        await DeployCommand._commandCompileMod(fileUri?.fsPath, context);
      }),
    ];

    return disposable;
	}

  private constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  public static async _commandCompileMod(filePath: string | undefined, context: vscode.ExtensionContext) {
    let mods;
    if (filePath) {
      mods = [ { label: path.basename(filePath), detail: filePath } ];
    }
    else {
      mods = DeployCommand._findMods();
      if (mods.length === 0) {
        vscode.window.showWarningMessage('No \'modinfo.json\' found in workspace to build.');
        return;
      }
    }

    const selectedMods: vscode.QuickPickItem[] = [];
    if (mods.length > 1) {
      const result = await vscode.window.showQuickPick([{ label: 'All' }, ...mods], {
          title: 'Which mod do you want to deploy?',
          placeHolder: 'Pick a mod'
        });
      if (!result) {
        return;
      }
      if (!result.detail) { // item 'All' has no detail
        selectedMods.push(...mods);
      }
      else {
        selectedMods.push(result);
      }
    }
    else {
      selectedMods.push(mods[0]);
    }

    channel.show();

    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification,
      title: 'Building Anno mods', cancellable: true }, async (_progress, cancellation) => {
      for (const mod of selectedMods) {
        if (cancellation.isCancellationRequested) { break; }
        if (!mod.detail) { continue; }
        const options = { filePath: mod.detail, version: anno.ModInfo.readVersion(mod.detail) };
        if (!editor.ensureModsFolder(options)) { break; }
        const annoMods = editor.getModsFolder(options);
        if (!annoMods) { continue; }
        const annoRda = editor.isGamePathExtracted(options) ? editor.getGamePath(options) ?? '' : '';
        const builder = new ModBuilder(channel, context.asAbsolutePath, { annoMods, annoRda });
        if (!await builder.build(mod.detail, { refreshAssets: true, cancellation })) {
          if (!cancellation.isCancellationRequested) {
            vscode.window.showErrorMessage('Mod build failed. See the Anno Modding Tools output for details.');
          }
          break;
        }
      }
    });
  }

  private static _findMods() {
    let mods: vscode.QuickPickItem[] = [];
    const workspaces = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath) || [];
    for (const folder of workspaces) {
      mods.push(...(glob.sync('**/modinfo.{json,jsonc}', { cwd: folder, nodir: true }).map((e) => ({
        detail: path.join(folder, e),
        label: path.dirname(e)
      }))));
    }

    mods = mods.filter(e => !e.label.startsWith('out/') && !e.label.startsWith('out\\'));
    return mods;
  }
}
