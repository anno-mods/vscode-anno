/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('workspace auto-include discovery', () => {
  async function discover(open = false, scanExclude = '') {
    const filename = require.resolve('../../features/autoIncludes'), localRequire = createRequire(filename);
    const probed: string[] = [], read: string[] = [], logs: string[] = [];
    const uri = (fsPath: string) => ({ fsPath, path: fsPath, scheme: 'file', toString: () => fsPath });
    const files = ['/workspace/game/assets.xml', '/workspace/node_modules/tool/assets.xml', '/workspace/out/assets.xml',
      '/workspace/.rda-extraction/assets.xml', '/workspace/mod/marked.xml', '/workspace/mod/plain.xml'].map(uri);
    const text = '<ModOps><!-- auto include: assets_*.xml --><!-- /auto include --></ModOps>';
    const subscribe = () => ({ dispose() {} });
    let created!: (file: ReturnType<typeof uri>) => void;
    const searches: string[] = [], excludes: (string | undefined)[] = [], stats: string[] = [], opened: string[] = [];
    const timers = new Map<number, () => void>();
    let nextTimer = 0;
    let complete!: () => void;
    const done = new Promise<void>(resolve => { complete = resolve; });
    const overrides: Record<string, unknown> = {
      vscode: { workspace: {
        textDocuments: open ? [{ uri: files[0], getText: () => text }] : [],
        getWorkspaceFolder: () => ({ uri: uri('/workspace') }),
        findFiles: async (pattern: { baseUri?: { fsPath: string } } | string, exclude?: string) => {
          searches.push(typeof pattern === 'string' ? pattern : pattern.baseUri!.fsPath);
          excludes.push(exclude);
          return typeof pattern === 'string' || pattern.baseUri!.fsPath === '/workspace/mod' ? files : [];
        },
        getConfiguration: (section: string) => ({ get: (key: string) =>
          section === 'anno' && key === 'scanExclude' ? scanExclude : section === 'files' && key === 'exclude' ? { '**/.git': true } : undefined }),
        fs: {
          readFile: async (file: { fsPath: string }) => { read.push(file.fsPath); return Buffer.from(text); },
          stat: async (file: { fsPath: string }) => { stats.push(file.fsPath); return { type: 2 }; }
        },
        openTextDocument: async (file: { fsPath: string }) => {
          opened.push(file.fsPath);
          return { version: 1, getText: () => '<ModOps />' };
        },
        createFileSystemWatcher: () => ({ dispose() {}, onDidCreate: (callback: typeof created) => { created = callback; return subscribe(); }, onDidChange: subscribe, onDidDelete: subscribe }),
        onDidOpenTextDocument: subscribe, onDidChangeTextDocument: subscribe, onDidChangeWorkspaceFolders: subscribe
      }, FileType: { Directory: 2 }, RelativePattern: class { constructor(public baseUri: unknown, public pattern: string) {} },
      languages: { registerCompletionItemProvider: subscribe } },
      '../data/workspaceMods': { roots: async () => [uri('/workspace/mod')], contains: (file: { fsPath: string }) => file.fsPath.startsWith('/workspace/mod/'), onDidChange: subscribe },
      '../editor': { isGamePathExtracted: ({ version }: { version: number }) => version === 7, getGamePath: () => '/workspace/game' },
      '../anno': { GameVersion: { Anno7: 7, Anno8: 8 }, findModRoot: () => '/workspace/mod' },
      '../languages/xml/assetContext': {},
      '../data/autoIncludeProbe': { mayHaveAutoInclude: async (file: string) => { probed.push(file); return file.endsWith('/marked.xml'); } },
      '../utils/logger': { log(message: string) { logs.push(message); }, error(error: unknown) { throw error; } }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, Buffer, process,
      setTimeout: (callback: () => void) => { timers.set(++nextTimer, callback); complete(); return nextTimer; },
      clearTimeout: (id: number) => { timers.delete(id); },
      require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
    }, { filename });
    const subscriptions: { dispose(): void }[] = [];
    exports.activate({ subscriptions });
    await done;
    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    await settle();
    return { probed, read, logs, searches, excludes, stats, opened, create: (file: string) => created(uri(file)),
      async flush() {
        await settle();
        const callbacks = [...timers.values()];
        timers.clear();
        callbacks.forEach(callback => callback());
        await settle();
      },
      dispose: () => subscriptions.forEach(subscription => subscription.dispose()) };
  }

  test('skips game exports/tool outputs and fully reads only marker candidates', async () => {
    const h = await discover();
    assert.deepStrictEqual(h.probed, ['/workspace/mod/marked.xml', '/workspace/mod/plain.xml']);
    assert.deepStrictEqual(h.read, ['/workspace/mod/marked.xml']);
    await h.flush();
    assert.deepStrictEqual(h.opened, ['/workspace/mod/marked.xml']);
    assert.deepStrictEqual(h.logs, []);
  });

  test('open unsaved buffers remain eligible even inside an excluded game source', async () => {
    const h = await discover(true);
    assert.deepStrictEqual(h.probed, ['/workspace/mod/marked.xml', '/workspace/mod/plain.xml']);
    await h.flush();
    assert.deepStrictEqual(h.opened, ['/workspace/game/assets.xml', '/workspace/mod/marked.xml']);
    assert.deepStrictEqual(h.logs, []);
  });

  test('directory bursts skip excluded trees and scan each new parent once without empty scan logs', async () => {
    const h = await discover();
    h.create('/workspace/build');
    h.create('/workspace/build/native/source');
    h.create('/workspace/game/data');
    h.create('/workspace/mod/new/child');
    h.create('/workspace/mod/new');
    h.create('/workspace/mod/new/other');
    h.create('/workspace/mod/other');
    await h.flush();
    assert.deepStrictEqual(h.searches, ['/workspace/mod', '/workspace/mod/new', '/workspace/mod/other']);
    assert.ok(!h.stats.includes('/workspace/build/native/source'));
    assert.ok(!h.stats.includes('/workspace/game/data'));
    assert.deepStrictEqual(h.logs, []);
  });

  test('keeps the default files.exclude search without anno.scanExclude', async () => {
    const h = await discover();
    assert.deepStrictEqual(h.excludes, [undefined]);
  });

  test('skips anno.scanExclude folders in searches, probes and new directories', async () => {
    const h = await discover(false, 'mod');
    assert.deepStrictEqual(h.excludes, ['{**/.git,mod,mod/**}']);
    assert.deepStrictEqual(h.probed, [], 'results are filtered even if the search ignores the exclude');
    h.create('/workspace/mod/new');
    await h.flush();
    assert.deepStrictEqual(h.searches, ['/workspace/mod']);
    assert.ok(!h.stats.includes('/workspace/mod/new'));
  });

  test('disposal cancels queued directory discovery', async () => {
    const h = await discover();
    h.create('/workspace/mod/new');
    await new Promise<void>(resolve => setImmediate(resolve));
    h.dispose();
    await h.flush();
    assert.deepStrictEqual(h.searches, ['/workspace/mod']);
  });
});
