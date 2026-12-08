/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('translation import workspace boundaries', () => {
  test('searches and writes only local workspace folders', async () => {
    const filename = require.resolve('../../features/commands/importLoca'), localRequire = createRequire(filename), exports: any = {};
    const scanned: string[] = [], written: string[] = [];
    let command: () => Promise<void>;
    const overrides: Record<string, any> = {
      vscode: { commands: { registerCommand: (_id: string, callback: any) => { command = callback; return { dispose() {} }; } },
        workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: '/workspace' } }, { uri: { scheme: 'annorda', fsPath: '/' } }] },
        window: { showQuickPick: async () => 'english', showOpenDialog: async () => [{ scheme: 'file', fsPath: '/translations' }] } },
      glob: { sync: (_pattern: string, options: any) => { scanned.push(options.cwd); return ['texts_english.xml']; } },
      '../../editor/loca': { Loca: { LANGUAGES: ['english'], readTextsFromFile() {}, importTexts: (source: string, target: string) => { written.push(target); return 1; } } },
      '../channel': { log() {}, error() {} }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
    exports.ImportLoca.register({}); await command!(); await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(scanned, ['/translations', '/workspace']);
    assert.strictEqual(written.length, 1);
    assert.strictEqual(written[0], path.join('/workspace', 'texts_english.xml'));
  });
});
