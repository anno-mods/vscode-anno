import type * as vscode from 'vscode';

// Settings IDs intentionally contain dots.
/* eslint-disable @typescript-eslint/naming-convention */
export const legacy1800Settings = {
  '1800.gamePath': 'rdaFolder',
  '1800.modsFolder': 'modsFolder',
  '1800.autoGuid': 'autoGuid'
} as const;
/* eslint-enable @typescript-eslint/naming-convention */

/** Merge aliases per scope so legacy folder settings still override user settings. */
export function inspectSetting<T>(config: vscode.WorkspaceConfiguration, key: string) {
  const current = config.inspect<T>(key);
  const legacy = legacy1800Settings[key as keyof typeof legacy1800Settings];
  if (!legacy) { return current; }
  const previous = config.inspect<T>(legacy);
  return {
    key,
    defaultValue: current?.defaultValue,
    globalValue: current?.globalValue ?? previous?.globalValue,
    workspaceValue: current?.workspaceValue ?? previous?.workspaceValue,
    workspaceFolderValue: current?.workspaceFolderValue ?? previous?.workspaceFolderValue
  };
}

export function getSetting<T>(config: vscode.WorkspaceConfiguration, key: keyof typeof legacy1800Settings): T | undefined {
  const value = inspectSetting<T>(config, key);
  return value?.workspaceFolderValue ?? value?.workspaceValue ?? value?.globalValue ?? config.get<T>(key) ?? config.get<T>(legacy1800Settings[key]);
}

/** Move legacy values at their original scope, preserving explicit new values. */
export async function migrate1800Settings(workspace: typeof vscode.workspace, targets: typeof vscode.ConfigurationTarget,
  onError: (message: string) => void): Promise<void> {
  const scopes = [undefined, ...(workspace.workspaceFolders ?? []).map(folder => folder.uri)];
  for (const uri of scopes) {
    const config = workspace.getConfiguration('anno', uri);
    const levels = uri
      ? [['workspaceFolderValue', targets.WorkspaceFolder]] as const
      : [['globalValue', targets.Global], ['workspaceValue', targets.Workspace]] as const;
    for (const [key, legacy] of Object.entries(legacy1800Settings)) {
      for (const [level, target] of levels) {
        const previous = config.inspect(legacy)?.[level];
        if (previous === undefined) { continue; }
        try {
          if (config.inspect(key)?.[level] === undefined) { await config.update(key, previous, target); }
          // Retiring the alias lets Reset Setting stay reset on subsequent activations.
          // Never remove it until the replacement was written successfully.
          await config.update(legacy, undefined, target);
        }
        catch (error) { onError(`Could not migrate anno.${legacy} to anno.${key}: ${error}`); }
      }
    }
  }
}
