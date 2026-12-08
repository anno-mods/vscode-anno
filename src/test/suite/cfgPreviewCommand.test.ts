/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('progressive CFG preview command', () => {
  let root: string, dispose: () => void;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno preview command ')); dispose = () => {}; });
  teardown(() => { dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  async function until(predicate: () => boolean) {
    for (let i = 0; i < 1000 && !predicate(); i++) { await new Promise(resolve => setImmediate(resolve)); }
    assert.ok(predicate(), 'Expected preview operation to complete');
  }
  async function harness(extension = 'cfg') {
    const filename = require.resolve('../../features/commands/cfgPreview'), localRequire = createRequire(filename), exports: any = {};
    const sent: any[] = [];
    let command: any, receive: any, closed = 0, props = 0;
    let saved: any, watchersDisposed = 0, preparedRoots: string[] = [];
    const changes: any[] = [];
    const uri = (fsPath: string) => ({ fsPath, scheme: 'file', toString: () => fsPath });
    const node = (id: string) => ({ id, name: id, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], children: [] });
    const panel = { webview: { asWebviewUri: (value: any) => value, cspSource: 'test:',
      postMessage: async (value: any) => { sent.push(value); return true; },
      onDidReceiveMessage: (callback: any) => { receive = callback; return { dispose() {} }; } },
      onDidDispose: (callback: any) => { dispose = callback; } };
    const overrides: Record<string, any> = {
      vscode: { commands: { registerCommand: (_: string, callback: any) => { command = callback; } },
        RelativePattern: class { constructor(public base: string, public pattern: string) {} },
        Uri: { file: uri, joinPath: (base: any, ...parts: string[]) => uri(path.join(base.fsPath, ...parts)) }, ViewColumn: { Active: 1 },
        window: { createWebviewPanel: () => panel }, workspace: { textDocuments: [], onDidSaveTextDocument: (callback: any) => { saved = callback; return { dispose() {} }; },
          createFileSystemWatcher: () => ({ onDidChange: (callback: any) => changes.push(callback), onDidCreate() {}, onDidDelete() {}, dispose() { watchersDisposed++; } }) } },
      '../../anno': { findModRoot: () => root, ModInfo: { read: () => ({ game: 7 }) }, GameVersion: { Anno7: 7 } },
      '../../editor/gamePaths': { GamePaths: { getModsFolder: () => undefined, getGamePath: () => '/game' } },
      '../../data/modRegistry': { ModRegistry: { useAsync: async () => {}, resolveDependencies: () => ({ mods: [{ path: '/dependency-A' }, { path: '/dependency-B' }] }) } },
      '../channel': { log() {} },
      '../../utils/previewCache': { prunePreviewCache: async () => {} },
      '../cfgPreview/scene': { previewUpdates: async function* (_file: string, options: any) {
        try {
          preparedRoots = options.roots;
          options.dependency(path.join(root, 'base.cfg'));
          yield { type: 'main', propsPending: true, scene: { root: node('root'), meshCount: 1, warnings: [] } };
          props++;
          yield { type: 'prop', parentId: 'root', node: { ...node('prop'), gray: true }, meshCount: 2, warnings: [] };
          yield { type: 'complete', meshCount: 2, warnings: [] };
        } finally { closed++; }
      } }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, process, setTimeout, clearTimeout,
      require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
    exports.CfgPreviewCommand.register({ subscriptions: [], extensionUri: uri(root), globalStorageUri: uri(root), asAbsolutePath: () => root });
    await command(uri(path.join(root, `model.${extension}`)));
    return { sent, get preparedRoots() { return preparedRoots; }, receive: (message: any) => receive(message), change: (file: string) => changes.forEach(callback => callback(uri(path.join(root, file)))),
      save: (file: string) => saved({ uri: uri(path.join(root, file)) }), get watchersDisposed() { return watchersDisposed; },
      get props() { return props; }, get closed() { return closed; } };
  }
  test('waits for the main paint acknowledgement before requesting props', async () => {
    const h = await harness(); h.receive({ type: 'ready' });
    await until(() => h.sent.some(m => m.type === 'scene'));
    assert.strictEqual(h.props, 0);
    const main = h.sent.find(m => m.type === 'scene');
    h.receive({ type: 'loaded', loadId: main.loadId, viewMs: 1, models: 1 });
    await until(() => h.closed === 1);
    assert.strictEqual(h.props, 1);
    assert.deepStrictEqual(h.sent.map(m => m.type), ['loading', 'scene', 'prop', 'complete']);
    assert.strictEqual(h.sent.find(m => m.type === 'prop').node.gray, true);
  });
  test('looks up assets in reverse dependency load order after the current mod', async () => {
    const h = await harness(); h.receive({ type: 'ready' });
    await until(() => h.sent.some(m => m.type === 'scene'));
    assert.deepStrictEqual(Array.from(h.preparedRoots), [root, '/dependency-B', '/dependency-A']);
  });
  test('accepts CFG YAML files through the preview command', async () => {
    const h = await harness('cfg.yaml'); h.receive({ type: 'ready' });
    await until(() => h.sent.some(m => m.type === 'scene'));
    const main = h.sent.find(m => m.type === 'scene');
    h.receive({ type: 'loaded', loadId: main.loadId, viewMs: 1, models: 1 });
    await until(() => h.closed === 1);
    assert.strictEqual(h.props, 1);
  });
  test('closing before the main paint closes the generator without starting props', async () => {
    const h = await harness(); h.receive({ type: 'ready' });
    await until(() => h.sent.some(m => m.type === 'scene'));
    dispose(); dispose = () => {};
    await until(() => h.closed === 1);
    assert.strictEqual(h.props, 0);
    assert.ok(!h.sent.some(m => m.type === 'prop'));
  });
  test('a refresh invalidates the old paint acknowledgement and deferred work', async () => {
    const h = await harness(); h.receive({ type: 'ready' });
    await until(() => h.sent.filter(m => m.type === 'scene').length === 1);
    const old = h.sent.find(m => m.type === 'scene');
    h.receive({ type: 'refresh' });
    await until(() => h.sent.filter(m => m.type === 'scene').length === 2);
    const latest = h.sent.filter(m => m.type === 'scene')[1];
    h.receive({ type: 'loaded', loadId: old.loadId, viewMs: 1, models: 1 });
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(h.props, 0);
    h.receive({ type: 'loaded', loadId: latest.loadId, viewMs: 1, models: 1 });
    await until(() => h.closed === 2);
    assert.strictEqual(h.props, 1);
    assert.ok(h.sent.filter(m => m.type === 'prop').every(m => m.loadId === latest.loadId));
  });
  test('debounces dependency saves and changes, ignores unrelated files and releases watchers', async () => {
    const h = await harness('cfg.yaml'); h.receive({ type: 'ready' });
    await until(() => h.sent.some(m => m.type === 'scene'));
    h.receive({ type: 'loaded', loadId: h.sent.find(m => m.type === 'scene').loadId, viewMs: 1, models: 1 });
    await until(() => h.closed === 1);
    h.change('unrelated.cfg'); await new Promise(resolve => setTimeout(resolve, 250));
    assert.strictEqual(h.sent.filter(m => m.type === 'scene').length, 1);
    h.change('base.cfg'); h.save('base.cfg');
    await new Promise(resolve => setTimeout(resolve, 250));
    await until(() => h.sent.filter(m => m.type === 'scene').length === 2);
    dispose(); dispose = () => {};
    await until(() => h.closed === 2);
    assert.ok(h.watchersDisposed > 0);
  });
});
