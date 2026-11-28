import * as vscode from 'vscode';
import { runToolSync } from '../../tools/runtime';

import * as channel from '../channel';
import * as fsutils from '../../utils/fsutils';

/*
uses rdm4-bin from https://github.com/lukts30/rdm4
*/

export class RdmGlbConverter {
	public static register(context: vscode.ExtensionContext): vscode.Disposable[] {
    const disposable = [
      vscode.commands.registerCommand('anno-modding-tools.convertRdmToGlb', (fileUri) => {
        if (fileUri) {
          try {
            const sourceFile = fileUri.fsPath;
            const res = runToolSync(context.asAbsolutePath('./external'), 'rdm', [
              '-i', sourceFile,
              '-o', fsutils.dontOverwrite(fsutils.swapExtension(sourceFile, '.glb'), '.glb')
            ]);
          }
          catch (exception: any)
          {
            channel.error(exception.message);
          }
        }
      }),
    ];

    return disposable;
	}
}