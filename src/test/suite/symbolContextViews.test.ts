/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { parseAssetPatchTargets, parseAssetSymbols } from '../../data/symbolIndex';
import { getReferenceCandidates } from '../../data/referenceIndex';

suite('bounded symbol context views', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-symbol-views-')); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = (guid: string, name: string) => `<ModOps><Asset><Template>Product</Template><Values><Standard><GUID>${guid}</GUID><Name>${name}</Name></Standard><Product><Amount>1</Amount></Product></Values></Asset></ModOps>`;
  const metadata = { templates: new Map([['Product', { name: 'Product', properties: ['Standard', 'Product'] }]]),
    properties: new Map(), datasets: new Map() };
  const field = { name: 'Target', dataType: 'Asset', neededProperty: 'Product', children: [] };
  function harness() {
    const filename = require.resolve('../../data/symbols'), localRequire = createRequire(filename), exports: any = {};
    const mocks = {
      './rda': { sourceRevision: () => 'stable' },
      './symbolIndex': { parseAssetPatchTargets, parseAssetSymbols },
      '../anno': { GameVersion: { Anno7: 7 }, gameVersionName: String },
      '../editor': { getGamePath: () => '/fixture/install', hasGamePath: () => false },
      '../editor/modContext': { getVersion: () => 7, get: () => ({}) },
      '../anno/xml': { ASSETS_FILENAME_PATTERN_STRICT: '**/assets*.xml', AssetsDocument: { from(text: string) {
        return { assets: Object.fromEntries(parseAssetSymbols(text).map(asset => [asset.guid, asset])) };
      } } }, '../utils/logger': { warn() {} }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, process,
      require: (name: string) => name in mocks ? mocks[name as keyof typeof mocks] : localRequire(name) }, { filename });
    return exports.SymbolRegistry;
  }
  function mod(name: string) { const folder = path.join(root, name); fs.mkdirSync(folder); return { path: folder, id: name, game: 7 }; }

  test('ordinary documents in the same scope share a map and filtering index', () => {
    const registry = harness(), own = mod('one'), a = path.join(own.path, 'assets.xml'), b = path.join(own.path, 'assets_more.xml');
    registry.scanText(own, source('1', 'First'), a); registry.scanText(own, source('2', 'Second'), b);
    registry.setModContext(own, [], a);
    const first = registry.all(7, a), query = getReferenceCandidates(metadata, first, field);
    assert.strictEqual(registry.all(7, b), first);
    assert.strictEqual(registry.all(7, a), first);
    assert.strictEqual(getReferenceCandidates(metadata, registry.all(7, a), field), query);
    registry.scanText(own, source('1', 'First').replace('<Amount>1', '<Amount>2'), a);
    assert.strictEqual(registry.all(7, b), first, 'ordinary scalar edits preserve every cached context');
  });

  test('duplicate GUID definitions keep active-file precedence and reusable distinct views', () => {
    const registry = harness(), own = mod('one'), a = path.join(own.path, 'assets.xml'), b = path.join(own.path, 'assets_more.xml');
    registry.scanText(own, source('1', 'First'), a); registry.scanText(own, source('1', 'Second'), b);
    const first = registry.all(7, a), query = getReferenceCandidates(metadata, first, field), second = registry.all(7, b);
    assert.strictEqual(first.get('1').name, 'First'); assert.strictEqual(second.get('1').name, 'Second');
    assert.notStrictEqual(second, first); assert.strictEqual(registry.all(7, a), first);
    assert.strictEqual(getReferenceCandidates(metadata, registry.all(7, a), field), query);
  });

  test('retains at most three recent contexts and evicts the least recently used one', () => {
    const registry = harness();
    const docs = Array.from({ length: 4 }, (_, index) => {
      const own = mod(`mod-${index}`), filename = path.join(own.path, 'assets.xml');
      registry.scanText(own, source(String(index), `Asset${index}`), filename);
      registry.setModContext(own, [], filename);
      return filename;
    });
    const a = registry.all(7, docs[0]), b = registry.all(7, docs[1]); registry.all(7, docs[2]);
    assert.strictEqual(registry.all(7, docs[0]), a, 'touching a context makes it recent');
    registry.all(7, docs[3]);
    assert.strictEqual(registry.all(7, docs[0]), a);
    assert.notStrictEqual(registry.all(7, docs[1]), b, 'the fourth scope evicts an old map rather than growing the cache');
    assert.strictEqual(registry.all(7, docs[0]).size, 1, 'other mods never leak into a cached scope');
    registry.invalidateMod(path.dirname(docs[0]));
    assert.notStrictEqual(registry.all(7, docs[0]), a, 'manifest changes invalidate retained views');
  });
});
