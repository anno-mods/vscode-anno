/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('workspace mod scan roots', () => {
  let root: string;
  setup(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anno-workspace-mods-'))); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  function harness(discovered: string[], scanExclude = '') {
    const filename = require.resolve('../../data/workspaceMods'), localRequire = createRequire(filename);
    const uri = (fsPath: string) => ({ fsPath, scheme: 'file' });
    const documents: any[] = [], scans: string[] = [], invalidated: string[] = [];
    const configured: [string, readonly string[] | undefined][] = [];
    const events = new Map<string, (event: any) => unknown>(), timers = new Map<object, () => void>();
    const subscriptions: { dispose(): void }[] = [];
    const subscribe = (name: string) => (callback: (event: any) => unknown) => { events.set(name, callback); return { dispose() {} }; };
    const overrides = {
      vscode: { Uri: { file: uri }, workspace: {
        getConfiguration: () => ({ get: () => scanExclude }),
        workspaceFolders: [{ uri: uri(root) }], textDocuments: documents, getWorkspaceFolder: () => ({ uri: uri(root) }),
        createFileSystemWatcher: () => ({ dispose() {}, onDidCreate: subscribe('manifest-create'), onDidChange: subscribe('manifest-change'), onDidDelete: subscribe('manifest-delete') }),
        onDidChangeWorkspaceFolders: subscribe('folders'), onDidCreateFiles: subscribe('create'), onDidRenameFiles: subscribe('rename'),
        onDidDeleteFiles: subscribe('delete'), onDidOpenTextDocument: subscribe('open')
      } },
      './modRegistry': { ModRegistry: { setWorkspaceScanExcludes: (folder: string, patterns: readonly string[] | undefined) => configured.push([folder, patterns]), useAsync: async (folder: string) => { scans.push(folder); },
        roots: (folder: string) => discovered.filter(candidate => candidate === folder || candidate.startsWith(folder + path.sep)),
        invalidateDiscovery: (folder: string) => invalidated.push(folder) } },
      '../anno': { searchModPath: (file: string) => path.dirname(file) }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
      require: (name: string) => name in overrides ? overrides[name as keyof typeof overrides] : localRequire(name),
      setTimeout: (callback: () => void) => { const timer = {}; timers.set(timer, callback); return timer; },
      clearTimeout: (timer: object) => timers.delete(timer)
    });
    exports.activate({ subscriptions });
    return { api: exports, documents, scans, invalidated, configured, events, uri,
      flush: async () => {
        await new Promise<void>(resolve => setImmediate(resolve));
        const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback());
      }, dispose: () => subscriptions.forEach(subscription => subscription.dispose()) };
  }

  function mod(relative: string) {
    const folder = path.join(root, relative); fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'modinfo.json'), '{}'); return folder;
  }

  test('scans outer roots once and omits unrelated folders and deleted manifests', async () => {
    const parent = mod('repo/parent'), child = mod('repo/parent/sub/a/b/c/mod'), sibling = mod('other');
    const gone = mod('deleted'); fs.unlinkSync(path.join(gone, 'modinfo.json'));
    const h = harness([parent, child, sibling, gone]);
    const roots = await h.api.roots();
    assert.deepStrictEqual(Array.from(roots, (uri: any) => uri.fsPath), [parent, sibling]);
    assert.ok(h.api.contains(h.uri(path.join(child, 'data/assets.xml'))));
    assert.ok(!h.api.contains(h.uri(path.join(root, 'raw/data/assets.xml'))));
    h.dispose();
  });

  test('explicitly opened mods beyond discovery depth also discover their sub-mods', async () => {
    const deep = mod('a/b/c/d/e/mod'), child = mod('a/b/c/d/e/mod/sub/nested');
    const h = harness([]);
    h.documents.push({ uri: h.uri(path.join(deep, 'assets.xml')) });
    const roots = await h.api.roots();
    assert.deepStrictEqual(Array.from(roots, (uri: any) => uri.fsPath), [deep]);
    assert.ok(h.scans.includes(deep));
    assert.ok(h.api.contains(h.uri(path.join(child, 'assets.xml'))));
    h.dispose();
  });

  test('configures shared discovery exclusions before scanning and removes them on disposal', async () => {
    const h = harness([], ' mod/data/raw ; **/renders ');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(h.configured[0])), [root, ['mod/data/raw', '**/renders']]);
    await h.api.roots();
    h.dispose();
    const last = h.configured[h.configured.length - 1];
    assert.strictEqual(last[0], root);
    assert.strictEqual(last[1], undefined);
  });

  test('manifest and directory events invalidate shared discovery and batch notifications', async () => {
    const parent = mod('mod'), h = harness([parent]);
    await h.api.roots();
    let changed = 0;
    const listener = h.api.onDidChange(() => changed++);
    h.events.get('manifest-create')!(undefined); h.events.get('manifest-change')!(undefined);
    await h.flush();
    assert.strictEqual(changed, 1);
    h.events.get('rename')!({ files: [{ oldUri: h.uri(parent), newUri: h.uri(mod('moved')) }] });
    await h.flush();
    assert.strictEqual(changed, 2);
    h.events.get('delete')!({ files: [h.uri(parent)] });
    await h.flush();
    assert.strictEqual(changed, 3);
    assert.ok(h.invalidated.every(folder => folder === root));
    h.dispose(); listener.dispose();
    h.events.get('manifest-change')!(undefined); await h.flush();
    assert.strictEqual(changed, 3);
  });
});
