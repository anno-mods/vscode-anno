import * as vscode from 'vscode';
import { tools, Tool, toolAvailable } from '../tools/runtime';

export function activate(context: vscode.ExtensionContext) {
  const root = context.asAbsolutePath('./external');
  for (const tool of Object.keys(tools) as Tool[]) {
    void vscode.commands.executeCommand('setContext', `anno-modding-tools.tools.${tool}`, toolAvailable(root, tool));
  }
}
