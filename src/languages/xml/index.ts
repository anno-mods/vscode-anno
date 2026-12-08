import * as vscode from 'vscode';

import * as AssetsSymbolProvider from './assetsSymbolProvider';
import { OutlineSymbolProvider } from './outline';
import * as decorations from './decorations';
import * as gamePathHint from './gamePathHint';
import { AssetsActionProvider } from './diagnostics';
import { registerFolding } from './folding';
import { registerFormatter } from './formatter';
import { registerAutoClosing } from './autoClosing';
import * as autoComplete from './autoComplete';
import * as analyzer from './analyzer';
import * as assetCompletion from './assetCompletion';
import * as assetValidation from './assetValidation';

export function activate(context: vscode.ExtensionContext) {
  decorations.activate(context);
  gamePathHint.activate(context);
  context.subscriptions.push(
    vscode.Disposable.from(
      ...OutlineSymbolProvider.register(context),
      ...AssetsActionProvider.register(context),
      registerFolding('anno-xml'),
      registerFormatter('anno-xml'),
      registerAutoClosing(context),
      autoComplete.activate())
  );

  AssetsSymbolProvider.activate(context);
  analyzer.activate(context);
  assetCompletion.activate(context);
  assetValidation.activate(context);
}
