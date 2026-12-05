/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('symbol document lifecycle', () => {
  function harness(gate: Promise<void> = Promise.resolve(), workspace?: string, scanExclude: Record<string, boolean> = {}) {
    const filename = require.resolve('../../features/guidUtilsProvider'), localRequire = createRequire(filename);
    const callbacks = new Map<string, (event: any) => unknown>(), watchers = new Map<string, Map<string, (uri: any) => void>>();
    const calls: any[] = [];
    const timers = new Map<object, () => void>();
    const subscriptions: { dispose(): void }[] = [];
    let manifestChanged = true;
    const subscribe = (name: string) => (callback: (event: any) => unknown) => { callbacks.set(name, callback); return { dispose() {} }; };
    const own = { path: '/mods/own', id: 'own', game: 7, getAllDependencies: () => ['dependency'] };
    const dependency = { path: '/mods/dependency', id: 'dependency', game: 7 };
    const doc = { fileName: '/mods/own/assets.xml', languageId: 'anno-xml', uri: { fsPath: '/mods/own/assets.xml', scheme: 'file' }, getText: () => '<ModOps/>' };
    const registry = Object.fromEntries(['scanFolderAsync', 'scanText', 'setModContext', 'refreshFile', 'removeFile', 'closeFile', 'invalidateMod', 'resolve']
      .map(name => [name, (...args: any[]) => { calls.push([name, ...args]); }]));
    const overrides: any = {
      fs: { realpathSync: (folder: string) => folder, statSync: () => ({ isDirectory: () => true }) },
      vscode: { RelativePattern: class { constructor(public base: string, public pattern: string) {} },
        Uri: { file: (fsPath: string) => ({ fsPath }) },
        window: { activeTextEditor: undefined, onDidChangeActiveTextEditor: subscribe('active') },
        workspace: { textDocuments: [doc], getWorkspaceFolder: () => workspace ? { uri: { fsPath: workspace } } : undefined,
          getConfiguration: (section: string) => ({ get: (key: string, fallback?: unknown) =>
            section === 'anno' && key === 'scanExclude' ? scanExclude : fallback }),
          createFileSystemWatcher(pattern: any) {
            const events = new Map<string, (uri: any) => void>(); watchers.set(pattern.base, events);
            const on = (name: string) => (callback: (uri: any) => void) => { events.set(name, callback); return { dispose() {} }; };
            return { dispose() {}, onDidCreate: on('create'), onDidChange: on('change'), onDidDelete: on('delete') };
          }, onDidChangeTextDocument: subscribe('change'), onDidSaveTextDocument: subscribe('save'),
          onDidCloseTextDocument: subscribe('close'), onDidDeleteFiles: subscribe('delete'),
          onDidRenameFiles: subscribe('rename'), onDidChangeConfiguration: subscribe('configuration') } },
      '../anno/xml': { ASSETS_FILENAME_PATTERN_STRICT: '**/assets*.xml' },
      '../data/modRegistry': { ModRegistry: { findMod: () => own, useAsync: () => gate, resolveDependencies: (mod: any) => {
        calls.push(['resolveDependencies', mod]); return { mods: [dependency], missing: [] };
      },
        refreshMod: (root: string) => { calls.push(['refreshMod', root]); return manifestChanged; } } },
      '../data/symbols': { SymbolRegistry: registry }, '../data/workspaceScan': localRequire('../data/workspaceScan'),
      '../editor': { getModsFolder: () => undefined,
        getGamePath: () => '/fixture/install', ModContext: { getForDocument: () => ({ version: 7 }) } },
      '../editor/formats': { isAnnoXml: (value: any) => value.languageId === 'anno-xml' },
      '../features/guidCompletionItems': {}, './guidCompletionItems': { GuidCompletionItems: class {} },
      '../languages/xml/analyzer': { staticAnalyzer: { ensure: async () => ({ assets: undefined }) } },
      '../languages/xml/assetContext': { resolveAssetContext: () => ({ kind: 'value', propertyName: 'Factory', fieldPath: ['Amount'] }) },
      '../data/assetMetadata': { getAssetMetadata: async () => ({}) },
      '../languages/xml/assetRules': { resolvedFieldForContext: () => ({ dataType: 'Integer' }), isReference: () => false }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nexports.subscribe = subscribeToDocumentChanges; exports.hover = provideHover;',
      { exports, setTimeout: (callback: () => void) => { const timer = {}; timers.set(timer, callback); return timer; },
        clearTimeout: (timer: object) => timers.delete(timer), require: (name: string) => name in overrides ? overrides[name] : name.startsWith('.') ? {} : localRequire(name) });
    exports.subscribe({ subscriptions });
    return { doc, own, dependency, calls, watchers, exports, setManifestChanged: (value: boolean) => { manifestChanged = value; },
      dispose: () => subscriptions.forEach(subscription => subscription.dispose()),
      flush: async () => {
        const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback());
        await new Promise<void>(resolve => setImmediate(resolve));
      },
      emit: (name: string, event: any) => callbacks.get(name)!(event) };
  }

  test('scopes dependency scans to the current source and watches disk changes', async () => {
    const h = harness(); h.emit('change', { document: h.doc });
    await h.flush();
    assert.ok(h.calls.some(call => call[0] === 'scanFolderAsync' && call[1] === h.dependency && call[3] === h.doc.uri.fsPath
      && Array.isArray(call[4]) && call[4].length === 0));
    assert.ok(h.calls.some(call => call[0] === 'setModContext' && call[1] === h.own));
    const uri = { fsPath: '/mods/dependency/assets_extra.xml' };
    h.watchers.get('/mods/dependency')!.get('change')!(uri);
    assert.deepStrictEqual(h.calls[h.calls.length - 1], ['refreshFile', uri.fsPath]);
    h.watchers.get('/mods/dependency')!.get('delete')!(uri);
    assert.deepStrictEqual(h.calls[h.calls.length - 1], ['removeFile', uri.fsPath]);
  });

  test('passes anno.scanExclude folders below each mod root to its asset scan', async () => {
    const h = harness(Promise.resolve(), '/mods', { 'dependency/cache': true, 'own': true });
    h.emit('change', { document: h.doc });
    await h.flush();
    const ignores = (mod: unknown) => h.calls.find(call => call[0] === 'scanFolderAsync' && call[1] === mod)?.[4];
    assert.deepStrictEqual(ignores(h.dependency), ['cache', 'cache/**']);
    assert.deepStrictEqual(ignores(h.own), [], 'an open mod inside an excluded folder is still scanned');
  });

  test('buffer symbols are immediate while discovery is pending, and closed documents cannot publish old scopes', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const h = harness(gate);
    const pending = h.exports.refreshCustomAssets(h.doc);
    assert.ok(h.calls.some(call => call[0] === 'scanText'));
    assert.strictEqual(h.calls.some(call => call[0] === 'setModContext'), false);
    Object.assign(h.doc, { isClosed: true });
    release();
    await pending;
    assert.strictEqual(h.calls.some(call => call[0] === 'scanFolderAsync'), false);
    assert.strictEqual(h.calls.some(call => call[0] === 'setModContext'), false);
  });

  test('closes, saves, deletes and renames remove or replace file contributions', async () => {
    const h = harness(); h.emit('change', { document: h.doc });
    await h.flush();
    h.emit('close', h.doc); assert.deepStrictEqual(h.calls[h.calls.length - 1], ['closeFile', h.doc.uri.fsPath]);
    h.emit('delete', { files: [h.doc.uri] }); assert.deepStrictEqual(h.calls[h.calls.length - 1], ['removeFile', h.doc.uri.fsPath]);
    h.emit('save', h.doc); assert.ok(h.calls.some(call => call[0] === 'closeFile' && call[1] === h.doc.uri.fsPath));
    h.emit('rename', { files: [{ oldUri: h.doc.uri, newUri: { fsPath: '/mods/own/assets_new.xml' } }] });
    assert.ok(h.calls.some(call => call[0] === 'refreshFile' && call[1] === '/mods/own/assets_new.xml'));
    h.emit('save', { uri: { fsPath: '/mods/own/modinfo.json' } });
    await h.flush();
    assert.ok(h.calls.some(call => call[0] === 'invalidateMod' && call[1] === '/mods/own'));
  });

  test('ordinary numeric fields never request GUID hover annotations', async () => {
    const h = harness();
    const document = { ...h.doc, offsetAt: () => 10, getWordRangeAtPosition: () => undefined };
    assert.strictEqual(await h.exports.hover(document, { line: 0, character: 10 }, {}), undefined);
    assert.strictEqual(h.calls.some(call => call[0] === 'resolve'), false);
  });

  test('manifest saves and disk changes refresh the registry before rebuilding scopes', async () => {
    const h = harness(); h.emit('change', { document: h.doc }); h.calls.length = 0;
    h.emit('save', { uri: { fsPath: '/mods/own/modinfo.json' } });
    await h.flush();
    assert.deepStrictEqual(h.calls[0], ['refreshMod', '/mods/own']);
    assert.deepStrictEqual(h.calls[1], ['invalidateMod', '/mods/own']);
    assert.ok(h.calls.some(call => call[0] === 'setModContext'));
    h.calls.length = 0;
    h.watchers.get('/mods/dependency')!.get('change')!({ fsPath: '/mods/dependency/modinfo.json' });
    await h.flush();
    assert.deepStrictEqual(h.calls[0], ['refreshMod', '/mods/dependency']);
    assert.deepStrictEqual(h.calls[1], ['invalidateMod', '/mods/dependency']);
    for (const event of ['create', 'delete']) {
      h.calls.length = 0;
      h.watchers.get('/mods/dependency')!.get(event)!({ fsPath: '/mods/dependency/modinfo.jsonc' });
      await h.flush();
      assert.deepStrictEqual(h.calls[0], ['refreshMod', '/mods/dependency']);
      assert.deepStrictEqual(h.calls[1], ['invalidateMod', '/mods/dependency']);
    }
  });

  test('overlapping workspace/mod watchers and saves batch each root and rebuild scopes once', async () => {
    const h = harness(Promise.resolve(), '/mods');
    await h.exports.refreshCustomAssets(h.doc);
    h.calls.length = 0;
    const own = { fsPath: '/mods/own/modinfo.json' };
    const dependency = { fsPath: '/mods/dependency/modinfo.json' };
    h.watchers.get('/mods')!.get('change')!(own);
    h.watchers.get('/mods/own')!.get('change')!(own);
    h.emit('save', { uri: own });
    h.watchers.get('/mods')!.get('create')!(dependency);
    h.watchers.get('/mods/dependency')!.get('change')!(dependency);
    assert.strictEqual(h.calls.length, 0, 'wait for the manifest event batch');
    await h.flush();
    assert.deepStrictEqual(h.calls.filter(call => call[0] === 'refreshMod'), [
      ['refreshMod', '/mods/own'], ['refreshMod', '/mods/dependency']
    ]);
    assert.strictEqual(h.calls.filter(call => call[0] === 'invalidateMod').length, 2);
    assert.strictEqual(h.calls.filter(call => call[0] === 'setModContext').length, 1);

    // A delayed duplicate reaches the registry, but unchanged contents need no scopes rebuilt.
    h.calls.length = 0;
    h.setManifestChanged(false);
    h.watchers.get('/mods')!.get('change')!(own);
    await h.flush();
    assert.deepStrictEqual(h.calls, [['refreshMod', '/mods/own']]);
  });

  test('disposing cancels a pending manifest batch', async () => {
    const h = harness();
    h.emit('save', { uri: { fsPath: '/mods/own/modinfo.json' } });
    h.dispose();
    await h.flush();
    assert.deepStrictEqual(h.calls, []);
  });
});
