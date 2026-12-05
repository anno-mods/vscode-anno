/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('Lua namespace path diagnostics', () => {
  let root: string;

  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-path-diagnostics-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  type Published = { message: string; severity: number; source?: string };
  let searchExclude: string | undefined;
  /** Diagnostic collection changes made by the scans of the last harness. */
  let updates = 0;
  /** Starts another workspace scan, as a workspace folder change does. */
  let rescan: () => void = () => {};

  interface ScanOptions {
    /** Move the clock a whole slice on every reading, so the scan yields before each file. */
    sliceEveryFile?: boolean;
    /** Files that later workspace searches return. */
    laterFiles?: string[];
    /** Called when the scan yields to the event loop. */
    onYield?: () => void;
    noMods?: boolean;
  }

  const createFiles = (files: string[]) => files.map(file => {
    const fsPath = path.join(root, file);
    fs.mkdirSync(path.dirname(fsPath), { recursive: true });
    fs.writeFileSync(fsPath, '');
    return { fsPath, scheme: 'file', toString: () => fsPath };
  });

  const settle = async (done: () => boolean) => {
    for (let i = 0; i < 100 && !done(); i++) { await new Promise<void>(resolve => setImmediate(resolve)); }
  };

  async function scan(files: string[], modId = 'example-jakob', scanExclude = '', options: ScanOptions = {}) {
    fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify({ ModID: modId, Anno: 8 }));
    const searches = [createFiles(files), createFiles(options.laterFiles ?? files)];
    let searchCount = 0;
    const published = new Map<string, Published[]>();
    updates = 0;
    const folderListeners: (() => void)[] = [];
    rescan = () => folderListeners.forEach(listener => listener());
    const subscribe = () => ({ dispose() {} });
    const vscode = {
      RelativePattern: class { constructor(public base: unknown, public pattern: string) {} },
      Position: class { constructor(public line: number, public character: number) {} },
      Range: class { constructor(public start: unknown, public end: unknown) {} },
      Diagnostic: class {
        source?: string;
        constructor(public range: unknown, public message: string, public severity: number) {}
      },
      DiagnosticSeverity: { Warning: 1, Information: 2 },
      languages: {
        createDiagnosticCollection: () => ({
          set(target: any, diagnostics?: Published[]) {
            updates++;
            const entries: [any, Published[] | undefined][] = Array.isArray(target) ? target : [[target, diagnostics]];
            for (const [uri, list] of entries) {
              if (list?.length) { published.set(uri.toString(), list); } else { published.delete(uri.toString()); }
            }
          },
          forEach: (callback: (uri: any) => void) => [...published.keys()].forEach(file => callback({ toString: () => file })),
          has: (uri: any) => published.has(uri.toString()),
          delete(uri: any) { updates++; published.delete(uri.toString()); },
          dispose() {}
        })
      },
      workspace: {
        findFiles: async (_include: string, exclude: string) => { searchExclude = exclude; return searches[Math.min(searchCount++, 1)]; },
        getConfiguration: (section: string) => ({ get: (key: string) => section === 'anno' && key === 'scanExclude' ? scanExclude : {} }),
        onDidChangeWorkspaceFolders: (listener: () => void) => { folderListeners.push(listener); return { dispose() {} }; },
        onDidCreateFiles: subscribe,
        onDidRenameFiles: subscribe,
        onDidDeleteFiles: subscribe,
        onDidSaveTextDocument: subscribe
      }
    };
    // Use the real metadata reader, cache and workspace scan with an isolated VS Code API.
    const filename = require.resolve('../../editor/pathDiagnostics');
    const localRequire = createRequire(filename);
    const exports = {} as typeof import('../../editor/pathDiagnostics');
    let now = 0;
    const context: Record<string, unknown> = {
      exports,
      require: (name: string) => name === 'vscode' ? vscode : name === '../data/workspaceMods' ? {
        roots: async () => options.noMods ? [] : [{ fsPath: root, scheme: 'file' }],
        contains: (uri: { fsPath: string }) => uri.fsPath.startsWith(root + path.sep), onDidChange: subscribe
      } : localRequire(name),
      setImmediate: (callback: () => void) => { options.onYield?.(); return setImmediate(callback); }
    };
    if (options.sliceEveryFile) {
      context.Date = { now: () => now += 30 };
    }
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    await exports.activate({ subscriptions: [] } as any);
    return (file: string) => published.get(path.join(root, file)) ?? [];
  }

  const isLuaWarning = (diagnostic: { message: string }) => diagnostic.message.startsWith('`ubi/` for scripts');
  const isUppercase = (diagnostic: { message: string }) => diagnostic.message.startsWith('Avoid uppercase');

  test('does not check unrelated workspace files when no mod root is discovered', async () => {
    const diagnostics = await scan(['data/Unrelated.xml'], 'example-jakob', '', { noMods: true });
    assert.deepStrictEqual(diagnostics('data/Unrelated.xml'), []);
    assert.strictEqual(updates, 0);
  });

  test('sends no update for files without issues', async () => {
    await scan(['data/example.xml', 'data/other/example.dds']);
    assert.strictEqual(updates, 0);
  });

  test('checks the workspace in slices and publishes each slice', async () => {
    const files = ['data/One.xml', 'data/Two.xml', 'data/Three.xml'];
    let yields = 0;
    const diagnostics = await scan(files, 'example-jakob', '', { sliceEveryFile: true, onYield: () => yields++ });
    assert.strictEqual(yields, files.length);
    assert.strictEqual(updates, files.length);
    for (const file of files) {
      assert.ok(diagnostics(file).some(isUppercase), file);
    }
  });

  test('a newer workspace scan stops the one still running', async () => {
    let yields = 0;
    const diagnostics = await scan(['data/First.xml', 'data/Second.xml'], 'example-jakob', '', {
      sliceEveryFile: true,
      laterFiles: ['data/Later.xml'],
      onYield: () => { if (yields++ === 0) { rescan(); } }
    });
    await settle(() => diagnostics('data/Later.xml').length > 0);
    assert.ok(diagnostics('data/Later.xml').some(isUppercase));
    assert.deepStrictEqual(diagnostics('data/First.xml'), []);
    assert.deepStrictEqual(diagnostics('data/Second.xml'), []);
  });

  test('clears diagnostics a rescan no longer finds', async () => {
    const file = 'ubi/example.lua';
    const diagnostics = await scan([file]);
    assert.strictEqual(diagnostics(file).filter(isLuaWarning).length, 1);
    fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify({ ModID: 'example-ubi', Anno: 8 }));
    rescan();
    await settle(() => diagnostics(file).length === 0);
    assert.deepStrictEqual(diagnostics(file), []);
  });

  test('leaves anno.scanExclude folders out of the workspace search', async () => {
    await scan(['data/example.xml'], 'example-jakob', 'data/raw');
    assert.strictEqual(searchExclude, '{data/raw,data/raw/**,**/node_modules,**/.git,**/.*}');
    await scan(['data/example.xml']);
    assert.strictEqual(searchExclude, '{**/node_modules,**/.git,**/.*}');
  });

  for (const file of ['ubi/example.lua', 'ubi/helpers/example.lua']) {
    test(`warns about ${file}`, async () => {
      const diagnostics = await scan([file]);
      const warnings = diagnostics(file).filter(isLuaWarning);
      assert.strictEqual(warnings.length, 1);
      assert.strictEqual(warnings[0].severity, 1);
      assert.strictEqual(warnings[0].source, 'path-rules');
    });
  }

  test('preserves the ubi creator exception', async () => {
    const file = 'ubi/example.lua';
    for (const modId of ['example-ubi', 'ubi']) {
      const diagnostics = await scan([file], modId);
      assert.deepStrictEqual(diagnostics(file).filter(isLuaWarning), [], modId);
    }
  });

  test('does not exempt mods merely containing ubi before the creator suffix', async () => {
    const file = 'ubi/example.lua';
    const diagnostics = await scan([file], 'ubi-tools-jakob');
    assert.strictEqual(diagnostics(file).filter(isLuaWarning).length, 1);
  });

  test('ignores other namespaces and nested ubi folders', async () => {
    const files = ['ubisoft/example.lua', 'creator/ubi/example.lua', 'data/ubi/example.lua'];
    const diagnostics = await scan(files);
    for (const file of files) {
      assert.deepStrictEqual(diagnostics(file).filter(isLuaWarning), [], file);
    }
  });

  test('ignores non-Lua files in the ubi namespace', async () => {
    const files = ['ubi/example.xml', 'ubi/example.lua.bak'];
    const diagnostics = await scan(files);
    for (const file of files) {
      assert.deepStrictEqual(diagnostics(file).filter(isLuaWarning), [], file);
    }
  });

  test('keeps other path checks active for ubi creators', async () => {
    const files = ['ubi/example.lua', 'data/Some Folder/example.lua', 'data/modgraphics/example.cfg'];
    const diagnostics = await scan(files, 'example-ubi');
    assert.deepStrictEqual(diagnostics(files[0]).filter(isLuaWarning), []);
    assert.ok(diagnostics(files[1]).some(diagnostic => diagnostic.message.startsWith('Path contains spaces')));
    assert.ok(diagnostics(files[1]).some(diagnostic => diagnostic.message.startsWith('Avoid uppercase')));
    assert.ok(diagnostics(files[2]).some(diagnostic => diagnostic.message.startsWith('`modgraphics/`')));
  });
});
