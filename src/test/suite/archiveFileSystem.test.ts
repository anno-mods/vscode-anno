/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as vscode from 'vscode';
import { ArchiveFileSystem } from '../../data/archiveFileSystem';
import { archiveRoot, archiveSource } from '../../data/archiveUri';
import { GameVersion } from '../../anno';
import { disposeAnnomodSessions } from '../../tools/annomodSession';
import { writeRda } from '../rdaFixture';

suite('read-only game-data filesystem', () => {
  let root: string, provider: ArchiveFileSystem;
  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno filesystem '));
    provider = new ArchiveFileSystem(path.resolve(__dirname, '../../../external'));
  });
  teardown(() => { provider.dispose(); disposeAnnomodSessions(); fs.rmSync(root, { recursive: true, force: true }); });
  test('roundtrips mount sources and rejects traversal', () => {
    const source = path.join(root, 'game #?& files');
    const uri = archiveRoot(source, GameVersion.Anno7);
    assert.deepStrictEqual(archiveSource(vscode.Uri.parse(uri.toString())), { source, version: GameVersion.Anno7, relative: '' });
    assert.strictEqual(archiveSource(vscode.Uri.joinPath(uri, 'data', 'file.dds')).relative, 'data/file.dds');
    for (const uriPath of ['/../outside', '/data/./file', '/data\\outside', '/data/a:b']) {
      assert.throws(() => archiveSource(uri.with({ path: uriPath })), /NoPermissions/);
    }
  });
  test('root metadata stays lazy and mutations are always rejected', async () => {
    // This directory has no game data: stat must not start a native process.
    const uri = archiveRoot(root, GameVersion.Anno8);
    const stat = await provider.stat(uri);
    assert.strictEqual(stat.type, vscode.FileType.Directory);
    assert.strictEqual(stat.permissions, vscode.FilePermission.Readonly);
    for (const action of [() => provider.createDirectory(uri), () => provider.writeFile(uri), () => provider.delete(uri), () => provider.rename(uri)]) {
      assert.throws(action, /NoPermissions/);
    }
  });
  test('browses merged archives and opens exact binary contents through the shared session', async () => {
    writeRda(path.join(root, 'data1.rda'), { 'data/nested/base.cfg': '<Config/>', 'data/shared.dds': Buffer.from([0, 1]) });
    writeRda(path.join(root, 'data2.rda'), { 'DATA/shared.dds': Buffer.from([255, 0, 13, 10]), 'data/new.cfg': '<Config>new</Config>' });
    const uri = archiveRoot(root, GameVersion.Anno7);
    assert.deepStrictEqual(await provider.readDirectory(uri), [['data', vscode.FileType.Directory]]);
    const entries = await provider.readDirectory(vscode.Uri.joinPath(uri, 'data'));
    assert.deepStrictEqual(entries.map(([name, type]) => [name.toLowerCase(), type]), [['nested', vscode.FileType.Directory], ['new.cfg', vscode.FileType.File], ['shared.dds', vscode.FileType.File]]);
    const file = vscode.Uri.joinPath(uri, 'data', 'SHARED.dds');
    assert.strictEqual((await provider.stat(file)).size, 4);
    assert.deepStrictEqual(Buffer.from(await provider.readFile(file)), Buffer.from([255, 0, 13, 10]));
    await assert.rejects(provider.readFile(vscode.Uri.joinPath(uri, 'data')), (error: any) => error.code === vscode.FileSystemError.FileIsADirectory().code);
    await assert.rejects(provider.readFile(vscode.Uri.joinPath(uri, 'data/missing')), (error: any) => error.code === vscode.FileSystemError.FileNotFound().code);
    await assert.rejects(provider.readDirectory(file), (error: any) => error.code === vscode.FileSystemError.FileNotADirectory().code);
  });
  test('browses extracted game data without exposing unrelated installation files', async () => {
    fs.mkdirSync(path.join(root, 'data/folder'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data/folder/a.xml'), '<a/>');
    fs.writeFileSync(path.join(root, 'private.txt'), 'unrelated');
    const uri = archiveRoot(root, GameVersion.Anno8);
    assert.deepStrictEqual(await provider.readDirectory(uri), [['data', vscode.FileType.Directory]]);
    await assert.rejects(provider.readFile(vscode.Uri.joinPath(uri, 'private.txt')), (error: any) => error.code === vscode.FileSystemError.FileNotFound().code);
    const file = vscode.Uri.joinPath(uri, 'DATA/FOLDER/A.XML');
    assert.strictEqual(Buffer.from(await provider.readFile(file)).toString(), '<a/>');
    fs.writeFileSync(path.join(root, 'data/folder/a.xml'), '<updated/>');
    assert.strictEqual(Buffer.from(await provider.readFile(file)).toString(), '<updated/>');
  });
});

suite('automatic game-data workspace roots', () => {
  let root: string;
  const subscriptions: vscode.Disposable[] = [];
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno mounts ')); });
  teardown(() => { subscriptions.splice(0).forEach(item => item.dispose()); fs.rmSync(root, { recursive: true, force: true }); });
  async function harness(enabled = true, existingMount?: vscode.Uri) {
    const filename = require.resolve('../../data/archiveFileSystem'), localRequire = createRequire(filename), exports: any = {};
    const mods = [vscode.Uri.file(path.join(root, 'mod1800')), vscode.Uri.file(path.join(root, 'mod117'))];
    const versions = new Map([[mods[0].fsPath, GameVersion.Anno7], [mods[1].fsPath, GameVersion.Anno8]]);
    let discovered = mods, changes: (() => void) | undefined, configurationChanged: ((event: any) => void) | undefined;
    let workspaceChanged: (() => void) | undefined;
    let folders = [{ uri: vscode.Uri.file(root), name: 'Mods' }, ...(existingMount ? [{ uri: existingMount, name: 'Anno 1800 Data' }] : [])];
    const updates: any[][] = [];
    const overrides: Record<string, any> = {
      vscode: { ...vscode, workspace: { workspaceFolders: folders,
        registerFileSystemProvider: (_scheme: string, _provider: unknown, options: unknown) => { assert.deepStrictEqual(JSON.parse(JSON.stringify(options)), { isCaseSensitive: false, isReadonly: true }); return { dispose() {} }; },
        getConfiguration: () => ({ get: () => enabled }),
        onDidChangeConfiguration: (callback: any) => { configurationChanged = callback; return { dispose() {} }; },
        onDidChangeWorkspaceFolders: (callback: any) => { workspaceChanged = callback; return { dispose() {} }; },
        updateWorkspaceFolders: (_start: number, _count: number, ...next: any[]) => {
          updates.push(next); folders = next; overrides.vscode.workspace.workspaceFolders = folders;
          setImmediate(() => workspaceChanged?.()); return true;
        } } },
      '../anno': { GameVersion, gameSettingsId: (version: number) => version === 7 ? '1800' : '117', gameVersionName: (version: number) => version === 7 ? 'Anno 1800' : 'Anno 117', ModInfo: { readVersion: (file: string) => versions.get(file) } },
      '../editor/gamePaths': { GamePaths: { getGamePath: () => root } },
      '../editor/modContext': { onCheckDocumentContext() {} },
      './workspaceMods': { roots: async () => discovered, onDidChange: (callback: any) => { changes = callback; return { dispose() {} }; } },
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, process, setTimeout, clearTimeout, require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
    exports.activate({ subscriptions, asAbsolutePath: () => root });
    const settle = async () => { for (let i = 0; i < 10; i++) { await new Promise(resolve => setImmediate(resolve)); } };
    await settle();
    return { updates, get folders() { return folders; }, settle,
      async discover(uris: vscode.Uri[]) { discovered = uris; changes?.(); await settle(); },
      async enable(value: boolean) { enabled = value; configurationChanged?.({ affectsConfiguration: () => true }); await settle(); } };
  }
  test('adds one root per detected game, preserves local folders and avoids duplicate updates', async () => {
    const h = await harness();
    assert.deepStrictEqual(h.folders.map(folder => folder.name), ['Mods', 'Anno 1800 Data', 'Anno 117 Data']);
    assert.strictEqual(h.updates.length, 1);
    assert.strictEqual(h.folders[0].uri.scheme, 'file');
    await h.discover([vscode.Uri.file(path.join(root, 'mod1800'))]);
    assert.deepStrictEqual(h.folders.map(folder => folder.name), ['Mods', 'Anno 1800 Data']);
    assert.strictEqual(h.updates.length, 2);
    await h.enable(false);
    assert.deepStrictEqual(h.folders.map(folder => folder.name), ['Mods']);
  });
  test('does not mount when disabled and mounts after enabling', async () => {
    const h = await harness(false);
    assert.strictEqual(h.updates.length, 0);
    await h.enable(true);
    assert.strictEqual(h.folders.length, 3);
    assert.strictEqual(h.updates.length, 1);
  });
  test('reuses saved roots after activation', async () => {
    const h = await harness(true, archiveRoot(root, GameVersion.Anno7));
    assert.strictEqual(h.folders.filter(folder => folder.uri.authority === '1800').length, 1);
    assert.strictEqual(h.updates.length, 1); // Only the newly detected 117 root.
  });
});
