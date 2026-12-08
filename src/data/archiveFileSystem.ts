import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { GameVersion, gameVersionName, ModInfo } from '../anno';
import { GamePaths } from '../editor/gamePaths';
import * as modContext from '../editor/modContext';
import { archiveSession, ArchiveSessionError, ArchiveFileInfo, supportsArchiveBrowsing } from '../tools/annomodSession';
import * as workspaceMods from './workspaceMods';
import { ARCHIVE_SCHEME, archiveRoot, archiveSource } from './archiveUri';
import * as logger from '../utils/logger';

interface ObservedSource {
  root: vscode.Uri;
  directories: Map<string, ArchiveFileInfo[]>;
  files: Set<string>;
}
interface SourceWatch { references: number; dispose(): void; }

export class ArchiveFileSystem implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changes.event;
  private readonly revisions = new Map<string, number>();
  private readonly observed = new Map<string, ObservedSource>();
  private readonly watches = new Map<string, SourceWatch>();
  constructor(private readonly external: string) {}
  private observe(uri: vscode.Uri): ObservedSource {
    const { source } = archiveSource(uri);
    let state = this.observed.get(source);
    if (!state) {
      state = { root: uri.with({ path: '/' }), directories: new Map(), files: new Set() };
      this.observed.set(source, state);
    }
    return state;
  }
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
      if (info.type === 'file') { this.observe(uri).files.add(relative); }
      return { type: info.type === 'directory' ? vscode.FileType.Directory : vscode.FileType.File, size: info.size, ctime: 0, mtime: this.revisions.get(source) ?? 0, permissions: vscode.FilePermission.Readonly };
    });
  }
  readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    return this.request(uri, async ({ source, relative }) => {
      const entries = await archiveSession(this.external, source).metadata('readDirectory', relative);
      this.observe(uri).directories.set(relative, entries);
      return entries.map(info => [info.name, info.type === 'directory' ? vscode.FileType.Directory : vscode.FileType.File]);
    });
  }
  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    if ((await this.stat(uri)).type === vscode.FileType.Directory) { throw vscode.FileSystemError.FileIsADirectory(uri); }
    return this.request(uri, async ({ source, relative }) => {
      const bytes = await archiveSession(this.external, source).read(relative);
      if (!bytes) { throw vscode.FileSystemError.FileNotFound(uri); }
      return bytes;
    });
  }

  /** Revisit only directories and files already used by Explorer or editors. */
  private async archiveChanges(source: string): Promise<vscode.FileChangeEvent[]> {
    const state = this.observed.get(source);
    if (!state) { return []; }
    const events: vscode.FileChangeEvent[] = [], session = archiveSession(this.external, source);
    const entryUri = (directory: string, name: string) => vscode.Uri.joinPath(state.root, directory, name);
    for (const [directory, previous] of [...state.directories]) {
      let entries: ArchiveFileInfo[];
      try { entries = await session.metadata('readDirectory', directory); }
      catch (error) {
        if (!(error instanceof ArchiveSessionError) || !['not_found', 'not_directory'].includes(error.code)) { throw error; }
        state.directories.delete(directory);
        events.push({ type: vscode.FileChangeType.Deleted, uri: vscode.Uri.joinPath(state.root, directory) });
        continue;
      }
      state.directories.set(directory, entries);
      const old = new Map(previous.map(info => [info.name.toLowerCase(), info]));
      const next = new Map(entries.map(info => [info.name.toLowerCase(), info]));
      for (const [name, info] of old) {
        if (!next.has(name) || next.get(name)!.type !== info.type) {
          events.push({ type: vscode.FileChangeType.Deleted, uri: entryUri(directory, info.name) });
        }
      }
      for (const [name, info] of next) {
        const created = !old.has(name) || old.get(name)!.type !== info.type;
        events.push({ type: created ? vscode.FileChangeType.Created : vscode.FileChangeType.Changed, uri: entryUri(directory, info.name) });
      }
      events.push({ type: vscode.FileChangeType.Changed, uri: vscode.Uri.joinPath(state.root, directory) });
    }
    const emitted = new Set(events.map(event => event.uri.toString().toLowerCase()));
    // Files can be opened directly without browsing their parent folder first.
    for (const relative of [...state.files]) {
      const uri = vscode.Uri.joinPath(state.root, relative);
      if (emitted.has(uri.toString().toLowerCase())) { continue; }
      try {
        await session.metadata('stat', relative);
        events.push({ type: vscode.FileChangeType.Changed, uri });
      } catch (error) {
        if (!(error instanceof ArchiveSessionError) || error.code !== 'not_found') { throw error; }
        state.files.delete(relative);
        events.push({ type: vscode.FileChangeType.Deleted, uri });
      }
    }
    return events;
  }

  watch(uri: vscode.Uri): vscode.Disposable {
    const { source } = archiveSource(uri);
    this.observe(uri);
    let shared = this.watches.get(source);
    if (!shared) {
      const singleArchive = fs.existsSync(source) && fs.statSync(source).isFile();
      const directory = singleArchive ? path.dirname(source) : source;
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(directory, '**/*'));
      let timer: NodeJS.Timeout | undefined, disposed = false, running = false, again = false;
      const refresh = async () => {
        if (disposed) { return; }
        if (running) { again = true; return; }
        running = true;
        try {
          const events = await this.archiveChanges(source);
          if (!disposed) { this.changes.fire(events); }
        } catch (error) {
          logger.warn(`Cannot refresh game files: ${error}`);
          if (!disposed) { this.changes.fire([{ type: vscode.FileChangeType.Changed, uri: this.observed.get(source)!.root }]); }
        } finally { running = false; if (again) { again = false; void refresh(); } }
      };
      const changed = (resource: vscode.Uri, type: vscode.FileChangeType) => {
        if (disposed) { return; }
        const relative = path.relative(source, resource.fsPath).split(path.sep).join('/');
        const archive = singleArchive ? path.resolve(resource.fsPath) === path.resolve(source)
          : ['', 'maindata', 'addondata'].includes(path.posix.dirname(relative).replace(/^\.$/, ''))
            && /(?:\.rda$|^file(?:_h)?\.db$)/i.test(path.posix.basename(relative));
        if (!archive && (singleArchive || !/^(?:data|addondata)(?:\/|$)/i.test(relative) || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative))) { return; }
        this.revisions.set(source, Date.now());
        if (archive) { clearTimeout(timer!); timer = setTimeout(() => { void refresh(); }, 150); }
        else {
          const root = this.observed.get(source)!.root;
          this.changes.fire([{ type, uri: vscode.Uri.joinPath(root, relative) },
            { type: vscode.FileChangeType.Changed, uri: vscode.Uri.joinPath(root, path.posix.dirname(relative)) }]);
        }
      };
      const subscriptions = [watcher.onDidChange(uri => changed(uri, vscode.FileChangeType.Changed)),
        watcher.onDidCreate(uri => changed(uri, vscode.FileChangeType.Created)), watcher.onDidDelete(uri => changed(uri, vscode.FileChangeType.Deleted))];
      shared = { references: 0, dispose() {
        disposed = true; clearTimeout(timer!); subscriptions.forEach(item => item.dispose()); watcher.dispose();
      } };
      this.watches.set(source, shared);
    }
    shared.references++;
    let disposed = false;
    return { dispose: () => {
      if (disposed) { return; } disposed = true;
      if (--shared!.references === 0) { shared!.dispose(); this.watches.delete(source); }
    } };
  }
  createDirectory(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  writeFile(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  delete(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  rename(uri: vscode.Uri): never { throw vscode.FileSystemError.NoPermissions(uri); }
  dispose() {
    this.watches.forEach(watch => watch.dispose()); this.watches.clear();
    this.observed.clear(); this.revisions.clear(); this.changes.dispose();
  }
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
          if (!source || !fs.existsSync(source) || !(await supportsArchiveBrowsing(context.asAbsolutePath('./external'), source))) { continue; }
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
