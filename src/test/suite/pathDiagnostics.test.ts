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

  async function scan(files: string[], modId = 'example-jakob') {
    fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify({ ModID: modId, Anno: 8 }));
    const uris = files.map(file => {
      const fsPath = path.join(root, file);
      fs.mkdirSync(path.dirname(fsPath), { recursive: true });
      fs.writeFileSync(fsPath, '');
      return { fsPath, scheme: 'file', toString: () => fsPath };
    });
    const published = new Map<string, { message: string; severity: number; source?: string }[]>();
    let processed = 0;
    const subscribe = () => ({ dispose() {} });
    const vscode = {
      Position: class { constructor(public line: number, public character: number) {} },
      Range: class { constructor(public start: unknown, public end: unknown) {} },
      Diagnostic: class {
        source?: string;
        constructor(public range: unknown, public message: string, public severity: number) {}
      },
      DiagnosticSeverity: { Warning: 1, Information: 2 },
      languages: {
        createDiagnosticCollection: () => ({
          set(uri: any, diagnostics: any[]) { published.set(uri.toString(), diagnostics); processed++; },
          delete(uri: any) { published.delete(uri.toString()); processed++; },
          dispose() {}
        })
      },
      workspace: {
        findFiles: async () => uris,
        getConfiguration: () => ({ get: () => ({}) }),
        onDidChangeWorkspaceFolders: subscribe,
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
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports,
      require: (name: string) => name === 'vscode' ? vscode : localRequire(name)
    }, { filename });
    exports.activate({ subscriptions: [] } as any);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.strictEqual(processed, files.length);
    return (file: string) => published.get(path.join(root, file)) ?? [];
  }

  const isLuaWarning = (diagnostic: { message: string }) => diagnostic.message.startsWith('`ubi/` for scripts');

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
