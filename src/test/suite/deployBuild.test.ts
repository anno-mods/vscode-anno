/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('native deploy command', () => {
  function fixture(success = true) {
    const calls: any[] = [], errors: string[] = [];
    const token = { isCancellationRequested: false, onCancellationRequested() { return { dispose() {} }; } };
    const filename = path.resolve(__dirname, '../../features/commands/deploy.js');
    const nativeRequire = createRequire(filename), exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, console, require(name: string) {
      if (name === 'vscode') { return { ProgressLocation: { Notification: 1 }, workspace: { workspaceFolders: [{ uri: { scheme: 'file', fsPath: '/workspace' } }, { uri: { scheme: 'annorda', fsPath: '/' } }] },
        window: { showQuickPick: async () => ({ label: 'All' }), showWarningMessage() {}, showErrorMessage(message: string) { errors.push(message); },
          withProgress(options: any, callback: any) { calls.push({ progress: options }); return callback({}, token); } } }; }
      if (name === 'glob') { return { sync: (_pattern: string, options: any) => {
        assert.strictEqual(options.cwd, '/workspace', 'Deploy must not scan virtual roots');
        return ['mods/1800/modinfo.json', 'mods/117/modinfo.json'];
      } }; }
      if (name === '../../anno') { return { ModInfo: { readVersion: (file: string) => file.includes('117') ? 8 : 7 } }; }
      if (name === '../../editor') { return { ensureModsFolder: () => true, getModsFolder: (options: any) => '/mods-' + options.version,
        isGamePathExtracted: (options: any) => options.version === 7, getGamePath: () => '/extracted' }; }
      if (name === '../channel') { return { show() {}, log() {}, error() {}, warn() {} }; }
      if (name === '../../builder') { return { ModBuilder: class {
        constructor(_logger: any, _absolute: any, private variables: any) {}
        build(file: string, options: any) { calls.push({ file, variables: this.variables, options }); return Promise.resolve(success); }
      } }; }
      return nativeRequire(name);
    } }, { filename });
    return { command: exports.DeployCommand, calls, errors, token };
  }

  test('keeps multi-mod selection, per-game destinations and extracted-source selection', async () => {
    const f = fixture();
    await f.command._commandCompileMod(undefined, { asAbsolutePath: (file: string) => file });
    const builds = f.calls.filter(call => call.file);
    assert.strictEqual(builds.length, 2);
    assert.strictEqual(builds[0].variables.annoMods, '/mods-7');
    assert.strictEqual(builds[0].variables.annoRda, '/extracted');
    assert.strictEqual(builds[1].variables.annoMods, '/mods-8');
    assert.strictEqual(builds[1].variables.annoRda, '');
    assert.ok(builds.every(call => call.options.refreshAssets && call.options.cancellation === f.token));
    assert.strictEqual(f.calls[0].progress.cancellable, true);
  });

  test('stops after a native failure and reports the output channel', async () => {
    const f = fixture(false);
    await f.command._commandCompileMod(undefined, { asAbsolutePath: (file: string) => file });
    assert.strictEqual(f.calls.filter(call => call.file).length, 1);
    assert.strictEqual(f.errors.length, 1);
  });

  test('cancelled deployment starts no further mods and shows no failure dialog', async () => {
    const f = fixture();
    f.token.isCancellationRequested = true;
    await f.command._commandCompileMod(undefined, { asAbsolutePath: (file: string) => file });
    assert.strictEqual(f.calls.filter(call => call.file).length, 0);
    assert.deepStrictEqual(f.errors, []);
  });
});
