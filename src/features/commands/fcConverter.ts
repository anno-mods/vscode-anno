import * as vscode from 'vscode';
import { runToolSync } from '../../tools/runtime';

import * as channel from '../channel';
import * as fsutils from '../../utils/fsutils';

/*
uses AnnoFCConverter from https://github.com/taubenangriff/AnnoFCConverter/
*/

export class FcConverter {
	public static register(context: vscode.ExtensionContext): vscode.Disposable[] {

    const disposable = [
      vscode.commands.registerCommand('anno-modding-tools.convertFcCf7', (fileUri) => {
        if (fileUri) {
          const res = runToolSync(context.asAbsolutePath('./external'), 'fc', [
            '-r', fileUri.fsPath,
            '-o', fsutils.dontOverwrite(fsutils.swapExtension(fileUri.fsPath, '.cf7'), '.cf7')
          ]);
          channel.log(res.toString());
        }
      }),
      vscode.commands.registerCommand('anno-modding-tools.convertCf7Fc', (fileUri) => {
        if (fileUri) {
          const res = runToolSync(context.asAbsolutePath('./external'), 'fc', [
            '-w', fileUri.fsPath,
            '-o', fsutils.dontOverwrite(fsutils.swapExtension(fileUri.fsPath, '.fc'), '.fc')
          ]);
          channel.log(res.toString());
        }
      })
    ];

    return disposable;
	}
}