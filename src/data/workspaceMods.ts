import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { searchModPath } from '../anno';
import { ModRegistry } from './modRegistry';
import { scanExcludePatterns } from './workspaceScan';

const listeners = new Set<() => void>();
let knownRoots: string[] = [];
const configuredWorkspaces = new Set<string>();

function configureExcludes() {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
  const patterns = scanExcludePatterns(vscode.workspace.getConfiguration('anno').get('scanExclude'));
  for (const previous of configuredWorkspaces) {
    if (!folders.some(folder => folder.uri.fsPath === previous)) {
      ModRegistry.setWorkspaceScanExcludes(previous, undefined);
      configuredWorkspaces.delete(previous);
    }
  }
  for (const folder of folders) {
    ModRegistry.setWorkspaceScanExcludes(folder.uri.fsPath, patterns);
    configuredWorkspaces.add(folder.uri.fsPath);
  }
  return folders;
}
const within = (file: string, root: string) => {
  const relative = path.relative(root, file);
  return relative === '' || !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
};
const hasManifest = (root: string) => ['modinfo.json', 'modinfo.jsonc'].some(name => {
  try { return fs.statSync(path.join(root, name)).isFile(); } catch { return false; }
});

/** Share the registry's discovery and search each outer mod once, including all its sub-mods. */
export async function roots(): Promise<vscode.Uri[]> {
  const folders = configureExcludes();
  await Promise.all(folders.map(folder => ModRegistry.useAsync(folder.uri.fsPath, true)));
  const candidates = folders.flatMap(folder => ModRegistry.roots(folder.uri.fsPath)).filter(hasManifest);
  // An explicitly opened mod remains usable beyond the initial discovery depth.
  for (const document of vscode.workspace.textDocuments) {
    if (document.uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(document.uri)) { continue; }
    const root = searchModPath(document.uri.fsPath);
    if (hasManifest(root) && !candidates.some(parent => within(root, parent))) {
      await ModRegistry.useAsync(root, true);
      candidates.push(root, ...ModRegistry.roots(root));
    }
  }
  knownRoots = [...new Set(candidates)];
  return knownRoots.filter(root => !knownRoots.some(parent => parent !== root && within(root, parent))).map(root => vscode.Uri.file(root));
}

export function contains(uri: vscode.Uri): boolean {
  return uri.scheme === 'file' && knownRoots.some(root => within(uri.fsPath, root));
}

export function onDidChange(listener: () => void): vscode.Disposable {
  listeners.add(listener);
  return { dispose() { listeners.delete(listener); } };
}

/** Refresh discovery for manifest changes and directory moves without probing unrelated XML. */
export function activate(context: vscode.ExtensionContext) {
  configureExcludes();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const invalidate = () => {
    if (disposed) { return; }
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (folder.uri.scheme === 'file') { ModRegistry.invalidateDiscovery(folder.uri.fsPath); }
    }
    if (timer) { clearTimeout(timer); }
    timer = setTimeout(() => {
      timer = undefined;
      for (const listener of listeners) { listener(); }
    }, 100);
  };
  const relevant = async (uri: vscode.Uri) => {
    if (uri.scheme !== 'file') { return; }
    if (/^modinfo\.jsonc?$/.test(path.basename(uri.fsPath))) { invalidate(); return; }
    try { if ((await fs.promises.stat(uri.fsPath)).isDirectory()) { invalidate(); } } catch { /* Deleted files are handled below. */ }
  };
  const deleted = (uri: vscode.Uri) => {
    if (/^modinfo\.jsonc?$/.test(path.basename(uri.fsPath)) || knownRoots.some(root => within(root, uri.fsPath))) { invalidate(); }
  };
  const watcher = vscode.workspace.createFileSystemWatcher('**/modinfo.{json,jsonc}');
  context.subscriptions.push(watcher,
    watcher.onDidCreate(invalidate), watcher.onDidChange(invalidate), watcher.onDidDelete(invalidate),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { configureExcludes(); invalidate(); }),
    vscode.workspace.onDidCreateFiles(event => { for (const uri of event.files) { void relevant(uri); } }),
    vscode.workspace.onDidRenameFiles(event => { for (const file of event.files) { deleted(file.oldUri); void relevant(file.newUri); } }),
    vscode.workspace.onDidDeleteFiles(event => event.files.forEach(deleted)),
    vscode.workspace.onDidOpenTextDocument(document => {
      if (document.uri.scheme === 'file' && vscode.workspace.getWorkspaceFolder(document.uri)
        && !contains(document.uri) && hasManifest(searchModPath(document.uri.fsPath))) { invalidate(); }
    }),
    { dispose() {
      disposed = true; if (timer) { clearTimeout(timer); } knownRoots = [];
      for (const folder of configuredWorkspaces) { ModRegistry.setWorkspaceScanExcludes(folder, undefined); }
      configuredWorkspaces.clear();
    } });
}
