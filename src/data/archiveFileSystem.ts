import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { GameVersion, gameVersionName, ModInfo } from '../anno';
import { GamePaths } from '../editor/gamePaths';
import * as modContext from '../editor/modContext';
import { archiveSession, ArchiveSessionError } from '../tools/annomodSession';
import * as workspaceMods from './workspaceMods';
import { ARCHIVE_SCHEME, archiveRoot, archiveSource } from './archiveUri';
import * as logger from '../utils/logger';

export class ArchiveFileSystem implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changes.event;
  private readonly revisions = new Map<string, number>();
  constructor(private readonly external: string) {}
  private async request<T>(uri: vscode.Uri, action: (source: ReturnType<typeof archiveSource>) => Promise<T>): Promise<T> {
    try { return await action(archiveSource(uri)); }
    catch (error) {
      if (error instanceof vscode.FileSystemError) { throw error; }
      if (error instanceof ArchiveSessionError && error.code === 'not_found') { throw vscode.FileSystemError.FileNotFound(uri); }
      if (error instanceof ArchiveSessionError && error.code === 'not_directory') { throw vscode.FileSystemError.FileNotADirectory(uri); }
      throw vscode.FileSystemError.Unavailable(error instanceof Error ? error.message : String(error));
    }
  }
  stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    return this.request(uri, async ({ source, relative }) => {
      // Adding the workspace root must not open or index the archives.
      if (!relative) { if (!fs.existsSync(source)) { throw vscode.FileSystemError.FileNotFound(uri); } return { type: vscode.FileType.Directory, size: 0, ctime: 0, mtime: 0, permissions: vscode.FilePermission.Readonly }; }
      const info = await archiveSession(this.external, source).metadata('stat', relative);
      return { type: info.type === 'directory' ? vscode.FileType.Directory : vscode.FileType.File, size: info.size, ctime: 0, mtime: this.revisions.get(source) ?? 0, permissions: vscode.FilePermission.Readonly };
    });
  }
  readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    return this.request(uri, async ({ source, relative }) => (await archiveSession(this.external, source).metadata('readDirectory', relative))
      .map(info => [info.name, info.type === 'directory' ? vscode.FileType.Directory : vscode.FileType.File]));
  }
  readFile(uri: vscode.Uri): Promise<Uint8Array> {
    return this.request(uri, async ({ source, relative }) => {
      const session = archiveSession(this.external, source);
      const info = await session.metadata('stat', relative);
      if (info.type === 'directory') { throw vscode.FileSystemError.FileIsADirectory(uri); }
      const bytes = await session.read(relative);
      if (!bytes) { throw vscode.FileSystemError.FileNotFound(uri); }
      return bytes;
    });
  }
  watch(uri: vscode.Uri): vscode.Disposable {
    const { source } = archiveSource(uri);
    const directory = fs.existsSync(source) && fs.statSync(source).isFile() ? path.dirname(source) : source;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(directory, '**/*'));
    let timer: NodeJS.Timeout | undefined;
    const changed = () => { this.revisions.set(source, Date.now()); clearTimeout(timer!); timer = setTimeout(() => this.changes.fire([{ type: vscode.FileChangeType.Changed, uri }]), 150); };
    const subscriptions = [watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed)];
    return { dispose() { clearTimeout(timer!); subscriptions.forEach(item => item.dispose()); watcher.dispose(); } };
  }
  createDirectory(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  writeFile(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  delete(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  rename(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  dispose() { this.revisions.clear(); this.changes.dispose(); }
}

/** Mount only game versions found in local mods, retaining the local folder first. */
export function activate(context: vscode.ExtensionContext) {
  const provider = new ArchiveFileSystem(context.asAbsolutePath('./external'));
  context.subscriptions.push(provider, vscode.workspace.registerFileSystemProvider(ARCHIVE_SCHEME, provider, { isCaseSensitive: false, isReadonly: true }));
  modContext.onCheckDocumentContext(document => document.uri.scheme === ARCHIVE_SCHEME ? new modContext.ModContext(document, archiveSource(document.uri).version) : undefined);
  let disposed = false, running = false, again = false, pendingUpdate = false;
  const refresh = async () => {
    if (disposed) { return; }
    if (running || pendingUpdate) { again = true; return; }
    running = true;
    try {
      const desired = new Map<string, { uri: vscode.Uri; name: string }>();
      if (vscode.workspace.getConfiguration('anno').get('showGameFiles', true)) {
        for (const root of await workspaceMods.roots()) {
          const version = ModInfo.readVersion(root.fsPath);
          if (version === GameVersion.Auto) { continue; }
          const source = GamePaths.getGamePath({ uri: root, version });
          if (!source || !fs.existsSync(source)) { continue; }
          const uri = archiveRoot(source, version);
          desired.set(uri.toString(), { uri, name: `${gameVersionName(version)} Data` });
        }
      }
      if (disposed) { return; }
      const folders = vscode.workspace.workspaceFolders ?? [];
      const existing = folders.filter(folder => folder.uri.scheme === ARCHIVE_SCHEME);
      const additions = [...desired.values()].filter(item => !existing.some(folder => folder.uri.toString() === item.uri.toString()));
      if (!additions.length && existing.every(folder => desired.has(folder.uri.toString()))) { return; }
      // One update, preserving local roots and their order. A single-folder
      // window transitions to a workspace and VS Code restarts the extension host.
      const next = [...folders.filter(folder => folder.uri.scheme !== ARCHIVE_SCHEME || desired.has(folder.uri.toString())).map(folder => ({ uri: folder.uri, name: folder.name })), ...additions];
      pendingUpdate = vscode.workspace.updateWorkspaceFolders(0, folders.length, ...next);
    } catch (error) { logger.warn(`Cannot mount game files: ${error}`); }
    finally { running = false; if (again && !pendingUpdate) { again = false; void refresh(); } }
  };
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => { pendingUpdate = false; void refresh(); }), workspaceMods.onDidChange(() => void refresh()),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('anno.showGameFiles') || event.affectsConfiguration('anno.1800.gamePath') || event.affectsConfiguration('anno.rdaFolder') || event.affectsConfiguration('anno.117.gamePath') || event.affectsConfiguration('anno.2070.gamePath')) { void refresh(); }
    }), { dispose() { disposed = true; } });
  void refresh();
}
