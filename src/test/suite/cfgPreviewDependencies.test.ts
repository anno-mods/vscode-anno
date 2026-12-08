/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as vscode from 'vscode';
import { ModInfo } from '../../anno';

suite('CFG preview manifest refresh', () => {
  let root: string, dispose: (() => void) | undefined;
  setup(() => { root = vscode.Uri.file(fs.mkdtempSync(path.join(os.tmpdir(), 'anno-preview-dependencies-'))).fsPath; });
  teardown(() => { dispose?.(); dispose = undefined; fs.rmSync(root, { recursive: true, force: true }); });
  const manifest = (dependencies: string[], name = 'modinfo.json', game = 7) => fs.writeFileSync(path.join(root, name),
    JSON.stringify({ Anno: game, ModID: 'preview-test', ModDependencies: dependencies }));

  async function harness() {
    const filename = require.resolve('../../features/commands/cfgPreview'), localRequire = createRequire(filename), exports: any = {};
    const prepared: string[][] = [], messages: any[] = [], changes: ((uri: vscode.Uri) => void)[] = [];
    let command: any, receive: any, save: any;
    const panel = { webview: { asWebviewUri: (uri: vscode.Uri) => uri, cspSource: 'test:',
      postMessage: async (message: any) => { messages.push(message); return true; },
      onDidReceiveMessage: (callback: any) => { receive = callback; return { dispose() {} }; } },
      onDidDispose: (callback: () => void) => { dispose = callback; } };
    const overrides: Record<string, any> = {
      vscode: { ...vscode, commands: { registerCommand: (_: string, callback: any) => { command = callback; } },
        window: { createWebviewPanel: () => panel }, workspace: { textDocuments: [],
          onDidSaveTextDocument: (callback: any) => { save = callback; return { dispose() {} }; },
          createFileSystemWatcher: () => ({ onDidChange: (callback: any) => changes.push(callback),
            onDidCreate: (callback: any) => changes.push(callback), onDidDelete() {}, dispose() {} }) } },
      '../../editor/gamePaths': { GamePaths: { getModsFolder: () => undefined, getGamePath: () => undefined } },
      '../../data/modRegistry': { ModRegistry: { useAsync: async () => {},
        resolveDependencies: (mod: ModInfo) => ({ mods: mod.getAllDependencies().filter(id => typeof id === 'string')
          .map(id => ({ path: path.join(root, id) })) }) } },
      '../channel': { log() {} }, '../../utils/previewCache': { prunePreviewCache: async () => {} },
      '../cfgPreview/scene': { previewUpdates: async function* (_file: string, options: { roots: string[] }) {
        prepared.push(options.roots);
        yield { type: 'complete', meshCount: 1, warnings: [] };
      } }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, process, setTimeout, clearTimeout,
      require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
    const uri = vscode.Uri.file(root);
    exports.CfgPreviewCommand.register({ subscriptions: [], extensionUri: uri, globalStorageUri: uri, asAbsolutePath: () => root });
    const model = path.join(root, 'model.cfg'); fs.writeFileSync(model, '<Config/>');
    await command(vscode.Uri.file(model));
    const waitFor = async (count: number, type = 'complete') => {
      for (let i = 0; i < 200 && messages.filter(message => message.type === type).length < count; i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.strictEqual(messages.filter(message => message.type === type).length, count, JSON.stringify(messages));
      await new Promise(resolve => setImmediate(resolve));
    };
    receive({ type: 'ready' }); await waitFor(1);
    return { prepared, messages, waitFor, refresh: () => receive({ type: 'refresh' }),
      save: (name: string) => save({ uri: vscode.Uri.file(path.join(root, name)) }),
      change: (name: string) => changes.forEach(callback => callback(vscode.Uri.file(path.join(root, name)))) };
  }

  for (const trigger of ['refresh', 'save-json', 'create-jsonc']) {
    test(`${trigger} replaces the dependency list without reopening the preview`, async () => {
      manifest(['old-dependency']);
      const h = await harness();
      assert.deepStrictEqual(Array.from(h.prepared[0]), [root, path.join(root, 'old-dependency')]);
      const name = trigger === 'create-jsonc' ? 'modinfo.jsonc' : 'modinfo.json';
      manifest(['new-dependency'], name);
      if (trigger === 'refresh') { h.refresh(); }
      else if (trigger === 'save-json') { h.save(name); }
      else { h.change(name); }
      await h.waitFor(2);
      assert.deepStrictEqual(Array.from(h.prepared[1]), [root, path.join(root, 'new-dependency')]);
      manifest([], name); h.refresh(); await h.waitFor(3);
      assert.deepStrictEqual(Array.from(h.prepared[2]), [root]);
    });
  }

  test('stops previewing when the saved manifest changes to an unsupported game', async () => {
    manifest([]);
    const h = await harness();
    manifest([], 'modinfo.json', 8); h.refresh(); await h.waitFor(1, 'error');
    assert.strictEqual(h.prepared.length, 1);
    assert.ok(h.messages.find(message => message.type === 'error').message.includes('Anno 1800'));
  });
});
