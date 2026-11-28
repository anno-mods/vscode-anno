/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { GameVersion } from '../../anno/gameVersion';

suite('persistent document-scoped symbols', () => {
  let root: string;
  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-symbol-cache-'));
    fs.mkdirSync(path.join(root, 'generated'));
    fs.writeFileSync(path.join(root, 'generated/assets.json'), JSON.stringify({ '7': { template: 'OldGame' } }));
  });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  function harness(paths: Record<string, string>) {
    const filename = require.resolve('../../data/symbols');
    const localRequire = createRequire(filename);
    let parses = 0;
    const requests: string[] = [];
    const mock = {
      './rda': { getAssetsXml(_version: number, filePath: string) { requests.push(filePath); return paths[filePath]; } },
      '../anno': { GameVersion, gameVersionName: String },
      '../editor': {
        getGamePath: ({ filePath }: any) => paths[filePath] ? path.dirname(paths[filePath]) : undefined,
        hasGamePath: ({ filePath }: any) => !!paths[filePath]
      },
      '../editor/modContext': { getVersion: () => GameVersion.Anno8, get: () => ({ document: { fileName: 'active.xml' } }) },
      '../anno/xml': { ASSETS_FILENAME_PATTERN_STRICT: '**/assets*.xml', AssetsDocument: { from(text: string) {
        parses++;
        try { return { assets: JSON.parse(text) }; } catch { return undefined; }
      } } },
      '../utils/logger': { errorMessage() {}, log() {} }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require(name: string) {
      return name in mock ? mock[name as keyof typeof mock] : localRequire(name);
    } }, { filename });
    exports.SymbolRegistry.init(path.join(root, 'generated'), path.join(root, 'storage'));
    return { registry: exports.SymbolRegistry, requests, get parses() { return parses; } };
  }
  function data(folder: string, assets: Record<string, unknown>) {
    const filename = path.join(root, folder, 'assets.xml');
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, JSON.stringify(assets));
    return filename;
  }

  test('cold startup builds the index and a fresh process reads it without parsing game XML', () => {
    const paths = { 'doc.xml': data('game', { '1': { guid: '1', template: 'Building' } }) };
    const cold = harness(paths);
    assert.strictEqual(cold.registry.resolve('1', GameVersion.Anno8, 'doc.xml').template, 'Building');
    assert.strictEqual(cold.parses, 1);
    cold.registry.all(GameVersion.Anno8, 'doc.xml');
    assert.strictEqual(cold.parses, 1);
    const warm = harness(paths);
    assert.strictEqual(warm.registry.resolve('1', GameVersion.Anno8, 'doc.xml').template, 'Building');
    assert.strictEqual(warm.parses, 0);
    assert.deepStrictEqual(warm.requests, ['doc.xml']);
  });

  test('a changed export revision rebuilds the persistent index at startup', () => {
    const paths = { 'doc.xml': data('game', { '1': { guid: '1', template: 'Building' } }) };
    harness(paths).registry.all(GameVersion.Anno8, 'doc.xml');
    fs.writeFileSync(paths['doc.xml'], JSON.stringify({ '2': { guid: '2', template: 'UpdatedBuilding' } }));
    const changed = harness(paths);
    assert.strictEqual(changed.registry.resolve('1', GameVersion.Anno8, 'doc.xml'), undefined);
    assert.strictEqual(changed.registry.resolve('2', GameVersion.Anno8, 'doc.xml').template, 'UpdatedBuilding');
    assert.strictEqual(changed.parses, 1);
  });

  test('switching documents does not select active-editor game data', () => {
    const paths = {
      'first.xml': data('first', { '1': { guid: '1', template: 'First' } }),
      'second.xml': data('second', { '1': { guid: '1', template: 'Second' } })
    };
    const test = harness(paths);
    assert.strictEqual(test.registry.resolve('1', GameVersion.Anno8, 'first.xml').template, 'First');
    assert.strictEqual(test.registry.resolve('1', GameVersion.Anno8, 'second.xml').template, 'Second');
    assert.strictEqual(test.registry.resolve('1', GameVersion.Anno8, 'first.xml').template, 'First');
    assert.deepStrictEqual(test.requests, ['first.xml', 'second.xml', 'first.xml']);
    assert.strictEqual(test.parses, 2);
  });

  test('reset preserves mod overrides and refreshes inherited templates against new vanilla data', () => {
    const paths = { 'doc.xml': data('game', {
      '1': { guid: '1', template: 'Building' }, '2': { guid: '2', template: 'Original' }
    }) };
    const test = harness(paths);
    const mod = { game: GameVersion.Anno8, id: 'test-mod' };
    test.registry.scanText(mod, JSON.stringify({ '2': { guid: '2', template: 'Modded' }, '3': { guid: '3', baseAsset: '1' } }), 'doc.xml');
    assert.strictEqual(test.registry.resolve('3', GameVersion.Anno8, 'doc.xml').template, 'Building');
    fs.writeFileSync(paths['doc.xml'], JSON.stringify({ '1': { guid: '1', template: 'Changed' }, '2': { guid: '2', template: 'NewOriginal' } }));
    test.registry.resetVanilla();
    assert.strictEqual(test.registry.resolve('2', GameVersion.Anno8, 'doc.xml').template, 'Modded');
    assert.strictEqual(test.registry.resolve('3', GameVersion.Anno8, 'doc.xml').template, 'Changed');
  });

  test('missing initial data can become available without restarting the extension', () => {
    const paths: Record<string, string> = {};
    const test = harness(paths);
    assert.strictEqual(test.registry.resolve('1', GameVersion.Anno8, 'doc.xml'), undefined);
    paths['doc.xml'] = data('game', { '1': { guid: '1', template: 'Available' } });
    assert.strictEqual(test.registry.resolve('1', GameVersion.Anno8, 'doc.xml').template, 'Available');
  });

  test('game caches stay separate and Auto resolves consistently to the 1800 fallback', () => {
    const test = harness({ 'doc.xml': data('game', { '7': { guid: '7', template: 'NewGame' } }) });
    assert.strictEqual(test.registry.resolve('7', GameVersion.Anno8, 'doc.xml').template, 'NewGame');
    assert.strictEqual(test.registry.resolve('7', GameVersion.Anno7, 'doc.xml').template, 'OldGame');
    assert.strictEqual(test.registry.resolve('7', GameVersion.Auto, 'doc.xml').template, 'OldGame');
    assert.strictEqual(test.registry.all(GameVersion.Anno8, 'doc.xml').get('7').template, 'NewGame');
  });
});
