/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as vscode from 'vscode';
import { checkMod, parseCheckReport, CheckReport } from '../../tools/check';
import { publishCheckReport } from '../../features/commands/checkMod';

const report = (): CheckReport => ({ formatVersion: 1, diagnostics: [],
  summary: { errors: 0, warnings: 0, complete: true, operationalError: false } });

suite('Annomod mod checks', () => {
  function bridge(capabilities: object = { tool: 'annomod', checkVersion: 1, commands: ['check'] }) {
    const calls: any[] = [];
    let failure: any;
    let output = JSON.stringify(report());
    const filename = require.resolve('../../tools/check'), nativeRequire = createRequire(filename), exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require(name: string) {
      if (name === './runtime') { return { async runTool(_external: string, _tool: string, args: string[], options: any, cancellation: any) {
        calls.push({ args: Array.from(args), options, cancellation });
        if (args[0] === '--capabilities') { return JSON.stringify(capabilities); }
        if (failure) { throw failure; }
        return output;
      } }; }
      return nativeRequire(name);
    } }, { filename });
    return { module: exports, calls, fail(error: any) { failure = error; }, output(text: string) { output = text; } };
  }

  test('passes literal paths, game data, dependency roots, offline mode and cancellation', async () => {
    const f = bridge(), cancellation = { isCancellationRequested: false };
    await f.module.checkMod('/tools', '-mod with spaces', { game: '117', rda: '/game data',
      mods: ['/dependency', '/dependency'], noGuidRanges: true }, cancellation);
    assert.deepStrictEqual(f.calls[1].args,
      ['check', '--json', '--game', '117', '--rda', '/game data', '--mods', '/dependency', '--no-guidranges', '--', '-mod with spaces']);
    assert.strictEqual(f.calls[1].cancellation, cancellation);
    assert.strictEqual(f.calls[1].options.includeStderr, undefined);
  });

  test('keeps reports from both validation failures and incomplete operational failures', async () => {
    for (const code of [1, 2]) {
      const f = bridge(), result = report();
      result.summary.errors = 1;
      result.summary.operationalError = code === 2;
      f.fail({ code, stdout: JSON.stringify(result), stderr: 'not JSON' });
      assert.strictEqual((await f.module.checkMod('/tools', '/mod', { game: '1800' })).summary.errors, 1);
    }
  });

  test('rejects older tools, malformed reports and process failures', async () => {
    const old = bridge({ tool: 'annomod', commands: ['build'] });
    await assert.rejects(old.module.checkMod('/tools', '/mod', { game: '2070' }), /needs an update/);
    assert.strictEqual(old.calls.length, 1);
    for (const text of ['{}', '{"formatVersion":2}', 'not JSON']) { assert.throws(() => parseCheckReport(text)); }
    const f = bridge();
    f.fail({ code: 'ENOENT', stdout: JSON.stringify(report()) });
    await assert.rejects(f.module.checkMod('/tools', '/mod', { game: '1800' }));
    f.fail({ code: 1, stdout: JSON.stringify(report()) });
    await assert.rejects(f.module.checkMod('/tools', '/mod', { game: '1800' }, { isCancellationRequested: true }));
  });

  test('publishes file locations, severities and codes, replaces stale results only for the checked mod', () => {
    const collection = vscode.languages.createDiagnosticCollection('annomod-check-test');
    const root = path.join(os.tmpdir(), 'anno-check-publish');
    try {
      const result = report();
      result.diagnostics = [
        { file: 'modinfo.jsonc', line: 4, severity: 'error', code: 'guid-declaration', message: 'Unknown reservation' },
        { file: 'data/assets.xml', line: 0, severity: 'warning', code: 'xml-comment', message: 'Invalid comment' },
        { file: 'data/assets.xml', line: 1, severity: 'info', code: 'patch-skipped', message: 'Needs game data' }
      ];
      publishCheckReport(collection, root, result);
      const error = collection.get(vscode.Uri.file(path.join(root, 'modinfo.jsonc')))![0];
      assert.strictEqual(error.range.start.line, 3);
      assert.strictEqual(error.severity, vscode.DiagnosticSeverity.Error);
      assert.strictEqual(error.code, 'guid-declaration');
      assert.strictEqual(error.source, 'Annomod CLI');
      const warnings = collection.get(vscode.Uri.file(path.join(root, 'data/assets.xml')))!;
      assert.strictEqual(warnings.length, 1);
      assert.strictEqual(warnings[0].range.start.line, 0);
      assert.strictEqual(warnings[0].severity, vscode.DiagnosticSeverity.Warning);
      const other = vscode.Uri.file(root + '-other/modinfo.json');
      collection.set(other, [error]);
      publishCheckReport(collection, root, report());
      assert.strictEqual(collection.get(vscode.Uri.file(path.join(root, 'modinfo.jsonc')))?.length ?? 0, 0);
      assert.strictEqual(collection.get(other)!.length, 1);
    } finally { collection.dispose(); }
  });

  test('real CLI reports GUID ownership failures without game data', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-check-real-'));
    const external = path.resolve(__dirname, '../../../external');
    const collection = vscode.languages.createDiagnosticCollection('annomod-check-real-test');
    try {
      fs.mkdirSync(path.join(root, 'data/config/export/main/asset'), { recursive: true });
      fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify({ ModID: 'check-test', Version: '1.0.0',
        Category: { English: 'Test' }, ModName: { English: 'Check Test' }, CreatorName: 'Check Test',
        GuidRanges: [{ '1500010714': 'Jakob' }] }));
      const asset = path.join(root, 'data/config/export/main/asset/assets.xml');
      const xml = (guid: number) => `<ModOps><ModOp Type="add" Path="/Assets"><Asset><Template>ItemEffectTargetPool</Template><Values><Standard><GUID>${guid}</GUID></Standard></Values></Asset></ModOp></ModOps>`;
      fs.writeFileSync(asset, xml(1500010717));
      const failure = await checkMod(external, root, { game: '1800', noGuidRanges: true });
      const issue = failure.diagnostics.find(d => d.code === 'guid-ownership');
      assert.ok(issue);
      assert.strictEqual(fs.realpathSync.native(issue!.file), fs.realpathSync.native(asset));
      assert.ok(!failure.summary.complete);
      publishCheckReport(collection, root, failure);
      const uri = vscode.Uri.file(fs.realpathSync.native(asset));
      assert.ok(collection.get(uri)!.some(diagnostic => diagnostic.code === 'guid-ownership'));
      fs.writeFileSync(asset, xml(1500010714));
      const fixed = await checkMod(external, root, { game: '1800', noGuidRanges: true });
      assert.strictEqual(fixed.summary.errors, 0);
      publishCheckReport(collection, root, fixed);
      assert.strictEqual(collection.get(uri)?.length ?? 0, 0);
    } finally { collection.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('command uses configured sources, publishes failed checks and preserves results on cancellation', async () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'anno-check-command-')));
    fs.writeFileSync(path.join(root, 'modinfo.jsonc'), '{}');
    const calls: any[] = [], warnings: string[] = [];
    const collection = vscode.languages.createDiagnosticCollection('annomod-command-test');
    const token = { isCancellationRequested: false };
    let cancel = false;
    const filename = require.resolve('../../features/commands/checkMod'), nativeRequire = createRequire(filename), exports: any = {};
    const overrides: Record<string, any> = {
      vscode: { ...vscode, workspace: { getConfiguration: () => ({ get: () => false }) },
        window: { withProgress: (_options: any, callback: any) => callback({}, token),
          showWarningMessage: (message: string) => warnings.push(message), showInformationMessage() {} },
        commands: { executeCommand: (id: string) => calls.push(id) } },
      '../../anno': { findModRoot: () => root, ModInfo: { read: () => ({ game: 8 }), readVersion: () => 8 } },
      '../../data/workspaceMods': { roots: async () => [] },
      '../../data/modRegistry': { ModRegistry: { useAsync: async () => {}, resolveDependencies: () => ({ mods: [{ path: '/dependency' }] }) } },
      '../../editor/gamePaths': { GamePaths: { getModsFolder: () => undefined, getGamePath: () => root } },
      '../channel': { log() {}, show() {} },
      '../../tools/check': { checkMod: async (_external: string, mod: string, options: any, cancellation: any) => {
        calls.push({ mod, options, cancellation });
        if (cancel) { token.isCancellationRequested = true; throw new Error('cancelled'); }
        const result = report();
        result.summary = { errors: 1, warnings: 0, complete: false, operationalError: false };
        result.diagnostics = [{ code: 'guid-ownership', severity: 'error', file: path.join(root, 'modinfo.jsonc'), line: 2, message: 'Wrong owner' }];
        return result;
      } }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require: (name: string) => overrides[name] ?? nativeRequire(name) }, { filename });
    try {
      const context = { asAbsolutePath: (relative: string) => relative };
      await exports.CheckModCommand.run(context, collection, vscode.Uri.file(path.join(root, 'modinfo.jsonc')));
      assert.strictEqual(calls[0].options.game, '117');
      assert.strictEqual(calls[0].options.rda, root);
      assert.strictEqual(calls[0].options.mods[0], '/dependency');
      assert.strictEqual(calls[0].options.noGuidRanges, true);
      assert.strictEqual(calls[0].cancellation, token);
      assert.ok(calls.includes('workbench.actions.view.problems'));
      assert.ok(warnings[0].includes('Some checks were skipped'));
      const uri = vscode.Uri.file(path.join(root, 'modinfo.jsonc'));
      const previous = collection.get(uri)![0];
      cancel = true;
      await exports.CheckModCommand.run(context, collection, uri);
      assert.strictEqual(collection.get(uri)![0].message, previous.message);
      assert.strictEqual(warnings.length, 1);
    } finally { collection.dispose(); fs.rmSync(root, { recursive: true, force: true }); }
  });
});
