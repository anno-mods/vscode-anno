/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import { GameVersion } from '../../anno/gameVersion';

suite('GUID generation document context', () => {
  test('uses the requested game and folder even when the other game has focus', () => {
    const filename = require.resolve('../../features/guidCounter');
    const localRequire = createRequire(filename);
    const inspections: string[] = [], updates: any[] = [], resolutions: any[] = [];
    const commands = new Map<string, () => void>();
    const mock = {
      vscode: {
        CompletionItem: class { constructor(public label: unknown, public kind: unknown) {} },
        CompletionItemKind: { Snippet: 1, Event: 2 }, ConfigurationTarget: { WorkspaceFolder: 3, Workspace: 2, Global: 1 },
        workspace: {
          getConfiguration: (_name: string, uri: any) => ({
            inspect(key: string) {
              inspections.push(key);
              if (key === '1800.autoGuid') { return undefined; }
              return { workspaceFolderValue: uri.fsPath === '117.xml' ? 100 : 200 };
            },
            update(key: string, value: number, scope: number) { updates.push({ key, value, scope, file: uri.fsPath }); }
          }), getWorkspaceFolder: () => ({ name: 'Fixture' })
        },
        commands: { registerCommand(name: string, callback: () => void) { commands.set(name, callback); return { dispose() {} }; } }
      },
      '../anno': { GameVersion, gameVersionName: String },
      '../editor/modContext': { getVersion: () => GameVersion.Anno7 },
      '../data/symbols': { SymbolRegistry: { resolve(...args: unknown[]) { resolutions.push(args); return undefined; } } }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require: (name: string) => name in mock ? mock[name as keyof typeof mock] : localRequire(name) });
    const counter = exports.GuidCounter;
    counter.register({ subscriptions: [] });
    counter.use({ fsPath: '117.xml' }, GameVersion.Anno8);
    assert.strictEqual(counter.getCompletionItems()[0].insertText, '100');
    commands.get('anno-modding-tools.incrementAutoGuid')!();
    assert.strictEqual(inspections[0], '117.autoGuid');
    assert.deepStrictEqual(updates[0], { key: '117.autoGuid', value: 101, scope: 3, file: '117.xml' });
    assert.deepStrictEqual(resolutions[0], ['100', GameVersion.Anno8, '117.xml']);
    counter.use({ fsPath: '1800.xml' }, GameVersion.Anno7);
    assert.strictEqual(counter.getCompletionItems()[0].insertText, '200');
    assert.strictEqual(inspections[1], '1800.autoGuid');
    commands.get('anno-modding-tools.incrementAutoGuid')!();
    assert.deepStrictEqual(updates[1], { key: '1800.autoGuid', value: 201, scope: 3, file: '1800.xml' });
  });
});
