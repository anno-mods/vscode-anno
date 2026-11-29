/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('workspace auto-include discovery', () => {
  async function discover(open = false) {
    const filename = require.resolve('../../features/autoIncludes'), localRequire = createRequire(filename);
    const probed: string[] = [], read: string[] = [], logs: string[] = [];
    const uri = (fsPath: string) => ({ fsPath, path: fsPath, scheme: 'file', toString: () => fsPath });
    const files = ['/workspace/game/assets.xml', '/workspace/node_modules/tool/assets.xml', '/workspace/out/assets.xml',
      '/workspace/.rda-extraction/assets.xml', '/workspace/mod/marked.xml', '/workspace/mod/plain.xml'].map(uri);
    const text = '<ModOps><!-- auto include: assets_*.xml --><!-- /auto include --></ModOps>';
    const subscribe = () => ({ dispose() {} });
    let complete!: () => void;
    const done = new Promise<void>(resolve => { complete = resolve; });
    const overrides: Record<string, unknown> = {
      vscode: { workspace: {
        textDocuments: open ? [{ uri: files[0], getText: () => text }] : [],
        getWorkspaceFolder: () => ({ uri: uri('/workspace') }),
        findFiles: async () => files,
        fs: { readFile: async (file: { fsPath: string }) => { read.push(file.fsPath); return Buffer.from(text); } },
        createFileSystemWatcher: () => ({ dispose() {}, onDidCreate: subscribe, onDidChange: subscribe, onDidDelete: subscribe }),
        onDidOpenTextDocument: subscribe, onDidChangeTextDocument: subscribe, onDidChangeWorkspaceFolders: subscribe
      }, languages: { registerCompletionItemProvider: subscribe } },
      '../editor': { isGamePathExtracted: ({ version }: { version: number }) => version === 7, getGamePath: () => '/workspace/game' },
      '../anno': { GameVersion: { Anno7: 7, Anno8: 8 } },
      '../languages/xml/assetContext': {},
      '../data/autoIncludeProbe': { mayHaveAutoInclude: async (file: string) => { probed.push(file); return file.endsWith('/marked.xml'); } },
      '../utils/logger': { log(message: string) { logs.push(message); complete(); }, error(error: unknown) { throw error; } }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, Buffer, setTimeout: () => 1, clearTimeout() {},
      require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
    }, { filename });
    exports.activate({ subscriptions: [] });
    await done;
    return { probed, read, logs };
  }

  test('skips game exports/tool outputs and fully reads only marker candidates', async () => {
    const h = await discover();
    assert.deepStrictEqual(h.probed, ['/workspace/mod/marked.xml', '/workspace/mod/plain.xml']);
    assert.deepStrictEqual(h.read, ['/workspace/mod/marked.xml']);
    assert.ok(h.logs[0].includes('1 indexes'));
  });

  test('open unsaved buffers remain eligible even inside an excluded game source', async () => {
    const h = await discover(true);
    assert.deepStrictEqual(h.probed, ['/workspace/mod/marked.xml', '/workspace/mod/plain.xml']);
    assert.ok(h.logs[0].includes('2 indexes'));
  });
});
