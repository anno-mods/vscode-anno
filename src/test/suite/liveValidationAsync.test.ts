/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { TestCancellationTokenSource } from '../cancellation';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function harness(version = 7, configured = true, exists = true) {
  const filename = require.resolve('../../languages/xml/diagnostics/life');
  const localRequire = createRequire(filename), exports: any = {};
  const published: any[][] = [], native: any[] = [], mainRequests: unknown[][] = [];
  const target = deferred<string>(), issues = deferred<any[]>();
  const uri = { fsPath: '/mod/assets.xml', toString: () => '/mod/assets.xml' };
  const doc = { fileName: uri.fsPath, uri, version: 1, isClosed: false, lineCount: 1, getText: () => '<ModOps/>',
    positionAt: (offset: number) => ({ line: 0, character: offset }),
    lineAt: () => ({ text: '<ModOps/>', range: { start: { translate: () => ({}) }, end: { translate: () => ({}) } } }) };
  const overrides: Record<string, any> = {
    fs: { existsSync: () => exists },
    '../../../anno': { GameVersion: { Anno5: 5, Anno8: 8 }, findModRoot: () => '/mod',
      getAssetsXmlPath: (...args: unknown[]) => { mainRequests.push(args); return args[1] === version ? uri.fsPath : undefined; },
      ModInfo: { readVersion: (root: string) => root === '/mod' ? version : 7 } },
    '../../../editor': { getModsFolder: () => undefined, hasGamePath: () => configured,
      getGamePathSetting: () => version === 8 ? '117.gamePath' : '1800.gamePath' },
    '../../../editor/formats': { isAssetsXml: () => true },
    '../../../data/rda': { getPatchTargetAsync: () => target.promise },
    '../../../tools/annomod': { fetchIssuesAsync: (...args: any[]) => { native.push(args); return issues.promise; } },
    vscode: {
      CancellationTokenSource: TestCancellationTokenSource,
      window: { createTextEditorDecorationType: () => ({}) },
      workspace: { getConfiguration: () => ({ get: () => 80 }) },
      languages: { createDiagnosticCollection: () => ({ set: (_uri: unknown, items: any[]) => published.push(items), delete() {} }) },
      ThemeColor: class {}, Range: class { constructor(public start: unknown, public end: unknown) {} }, DiagnosticSeverity: { Error: 0, Warning: 1 },
      Diagnostic: class { constructor(public range: unknown, public message: string, public severity: number) {} }
    }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
  return { live: exports, doc, target, issues, published, native, mainRequests };
}

suite('asynchronous live validation', () => {
  test('keeps the Anno 2070 mod root and version when resolving the main patch', async () => {
    const h = harness(5);
    h.doc.fileName = '/mod/data/config/game/assets.xml';
    h.doc.uri.fsPath = h.doc.fileName;
    h.target.resolve('/vanilla/data/config/game/assets.xml');
    h.issues.resolve([]);
    await h.live.refresh({}, h.doc);
    assert.deepStrictEqual(h.mainRequests.map(args => Array.from(args)), [['/mod', 5]]);
    assert.strictEqual(h.native[0][1], '/mod');
    assert.strictEqual(h.native[0][2], '/mod/data/config/game/assets.xml');
    assert.strictEqual(h.native[0][3], path.join('data', 'config', 'game', 'assets.xml'));
    assert.strictEqual(h.published[0].length, 0);
  });
  test('publishes analysis timeouts as warnings across the full first line', async () => {
    const h = harness();
    const line = h.doc.lineAt();
    h.doc.lineAt = () => line;
    h.target.resolve('/vanilla/assets.xml');
    h.issues.resolve([{ error: false, code: 'modop-analysis-timeout', line: 0,
      message: 'Live ModOp analysis timed out after 30 seconds.' }]);
    await h.live.refresh({}, h.doc);
    const [diagnostic] = h.published[0];
    assert.strictEqual(diagnostic.code, 'modop-analysis-timeout');
    assert.strictEqual(diagnostic.severity, 1);
    assert.strictEqual(diagnostic.range, line.range);
    assert.strictEqual(diagnostic.message, 'Live ModOp analysis timed out after 30 seconds.');
  });

  for (const [version, game] of [[7, '1800'], [8, '117']] as const) {
    for (const configured of [false, true]) {
      test(`${game} missing ${configured ? 'target links to setup' : 'setting is left to immediate validation'} (#61)`, async () => {
        const h = harness(version, configured, false);
        h.target.resolve(`/empty/${game}/assets.xml`);
        await h.live.refresh({}, h.doc);
        if (!configured) {
          assert.strictEqual(h.published[0].length, 0, 'the immediate setup warning must not be duplicated by live checks');
          assert.strictEqual(h.native.length, 0);
          return;
        }
        const diagnostic = h.published[0][0];
        assert.strictEqual(diagnostic.code, `anno.${game}.gamePath`);
        assert.ok(diagnostic.message.includes(configured ? `/empty/${game}/assets.xml` : `anno.${game}.gamePath`));
        assert.ok(!diagnostic.message.includes(game === '1800' ? 'anno.117' : 'anno.1800'));
        assert.strictEqual(h.native.length, 0);

        const filename = require.resolve('../../languages/xml/diagnostics/actions');
        const localRequire = createRequire(filename), exports: any = {};
        const overrides: Record<string, any> = {
          vscode: { CodeActionKind: { QuickFix: 'quickfix' }, CodeAction: class { constructor(public title: string) {} } },
          './life': h.live, './issues': {}, '../../../anno/xml': {},
          '../../../utils': { removeNulls: (value: unknown) => value !== undefined }, '../../../editor/modContext': {}
        };
        vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
        const actions = new exports.AssetsCodeActionProvider().provideCodeActions(h.doc, {}, { diagnostics: [diagnostic] }, {});
        assert.strictEqual(actions.length, 1);
        assert.strictEqual(actions[0].command.command, 'anno-modding-tools.configureGamePath');
        assert.strictEqual(actions[0].command.arguments[0], version);
        assert.strictEqual(actions[0].command.arguments[1], h.doc.uri);
      });
    }
  }

  test('waits for background extraction and native patching before publishing', async () => {
    const h = harness();
    const work = h.live.refresh({}, h.doc);
    assert.strictEqual(h.native.length, 0);
    h.target.resolve('/vanilla/assets.xml');
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.strictEqual(h.native.length, 1);
    assert.strictEqual(h.published.length, 0);
    h.issues.resolve([]);
    await work;
    assert.strictEqual(h.published.length, 1);
  });

  test('clearing during extraction prevents native work and stale results', async () => {
    const h = harness();
    const work = h.live.refresh({}, h.doc);
    h.live.clear(h.doc.uri);
    h.target.resolve('/vanilla/assets.xml');
    await work;
    assert.strictEqual(h.native.length, 0);
    assert.strictEqual(h.published.length, 0);
  });

  test('clearing during patching cancels the child and suppresses diagnostics', async () => {
    const h = harness();
    h.target.resolve('/vanilla/assets.xml');
    const work = h.live.refresh({}, h.doc);
    await new Promise<void>(resolve => setImmediate(resolve));
    const token = h.native[0][6];
    h.live.clear(h.doc.uri);
    assert.strictEqual(token.isCancellationRequested, true);
    h.issues.resolve([]);
    await work;
    assert.strictEqual(h.published.length, 0);
  });

  test('editing or closing during patching discards the old result', async () => {
    for (const change of ['edit', 'close']) {
      const h = harness();
      h.target.resolve('/vanilla/assets.xml');
      const work = h.live.refresh({}, h.doc);
      await new Promise<void>(resolve => setImmediate(resolve));
      if (change === 'edit') { h.doc.version++; } else { h.doc.isClosed = true; }
      h.issues.resolve([]);
      await work;
      assert.strictEqual(h.published.length, 0);
    }
  });
});
