import * as vscode from 'vscode';
import * as channel from '../channel';
import * as fs from 'fs';
import * as path from 'path';

import * as anno from '../../anno';
import * as fsutils from '../../utils/fsutils';
import * as annokit from '../../tools/annokit';

export class RunTests {
	public static register(context: vscode.ExtensionContext): vscode.Disposable[] {
    const disposable = [
      vscode.commands.registerCommand('anno-modding-tools.runTests', async (fileUri) => {
        const sourcePath = anno.findModRoot(fileUri.fsPath);
        const cachePath = path.join(sourcePath, '.modcache');
        fsutils.ensureDir(cachePath);

        const testInputPath = path.join(sourcePath, 'tests');
        channel.show();
        if (fs.existsSync(testInputPath)) {
          channel.log(`Run tests from ${testInputPath}`);

          const patchFilePath = anno.getAssetsXmlPath(sourcePath);
          if (!patchFilePath) {
            channel.error(`Cannot find '${patchFilePath}'`);
            return;
          }

          if (!annokit.test(testInputPath, sourcePath, patchFilePath, cachePath)) {
            return false;
          }
        }
        else {
          channel.log(`No test folder: ${testInputPath}`);
        }
      })
    ];

    return disposable;
	}
}
