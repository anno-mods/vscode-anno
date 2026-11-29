/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { GameVersion } from '../../anno/gameVersion';
import { writeRda } from '../rdaFixture';
import { hasGraphicsFile } from '../../anno';

suite('1800 archive game data', () => {
  const assets = 'data/config/export/main/asset/assets.xml';
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno rda data ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function harness(extracted = false) {
    const calls: string[] = [];
    const jobs: any[] = [];
    const database = { assets: [{ guid: '1' }], metadata: { templates: new Map(), properties: new Map(), datasets: new Map() }, durationMs: 1, cacheHit: false };
    let fail = false;
    const filename = require.resolve('../../data/rda'), localRequire = createRequire(filename);
    const exports = {} as typeof import('../../data/rda');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, require: (name: string) => ({
        vscode: {},
        '../editor': {
          getGamePath: () => root, isGamePathExtracted: () => extracted, getGamePathSetting: () => 'rdaFolder'
        },
        '../utils/logger': { error() {} },
        './gameDataWorkerClient': { runGameDataJob(job: any) { jobs.push(job); return Promise.resolve(database); } },
        '../tools/rdaConsole': { extract(archive: string, output: string, relative: string) {
          calls.push(archive);
          const file = path.join(output, relative);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, fail ? 'incomplete' : path.basename(archive));
          return !fail;
        } }
      } as Record<string, unknown>)[name] ?? localRequire(name)
    }, { filename });
    exports.init({ globalStorageUri: { fsPath: path.join(root, 'cache') }, asAbsolutePath: (p: string) => p } as any);
    return { rda: exports, calls, jobs, database, fail: () => { fail = true; } };
  }

  test('symbol and metadata consumers share one combined source request and snapshot', async () => {
    writeRda(path.join(root, 'data33.rda'), [assets]);
    const { rda, jobs, database } = harness();
    const symbols = rda.getDatabaseAsync(GameVersion.Anno7);
    const metadata = rda.getDatabaseAsync(GameVersion.Anno7);
    assert.strictEqual(symbols, metadata);
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual(jobs[0].type, 'database');
    assert.strictEqual((await symbols)!.assets, database.assets);
    assert.strictEqual((await metadata)!.metadata, database.metadata);
    assert.strictEqual(await rda.getDatabaseAsync(GameVersion.Anno7), database);
    assert.strictEqual(jobs.length, 1, 'unchanged sources reuse the complete snapshot');
    writeRda(path.join(root, 'data34.rda'), [assets]);
    await rda.getDatabaseAsync(GameVersion.Anno7);
    assert.strictEqual(jobs.length, 2, 'source updates issue one new combined request');
  });

  test('resolves assets and language patches independently from a partial archive folder', () => {
    writeRda(path.join(root, 'data0.rda'), ['data/config/gui/texts_brazilian.xml']);
    writeRda(path.join(root, 'data19.rda'), [assets, 'data/config/gui/texts_portuguese.xml']);
    writeRda(path.join(root, 'data33.rda'), [assets, 'data/config/gui/texts_english.xml']);
    const { rda, calls } = harness();
    for (const [patch, archive] of [['assets.xml', 'data33.rda'], ['texts_english.xml', 'data33.rda'],
      ['texts_portuguese.xml', 'data19.rda'], ['texts_brazilian.xml', 'data0.rda']]) {
      assert.strictEqual(fs.readFileSync(rda.getPatchTarget(patch, GameVersion.Anno7), 'utf8'), archive);
    }
    assert.strictEqual(calls.length, 4);
    rda.getAssetsXml(GameVersion.Anno7);
    assert.strictEqual(calls.length, 4, 'reuse extracted assets');
    const missing = rda.get('data/config/absent.xml', GameVersion.Anno7);
    assert.ok(!fs.existsSync(missing));
    assert.strictEqual(calls.length, 4, 'do not attempt extraction of absent files');
  });

  test('does not reuse cached files after archives are added, removed or updated', () => {
    const old = path.join(root, 'data9.rda'), newer = path.join(root, 'data33.rda');
    writeRda(old, [assets]);
    const { rda, calls } = harness();
    const first = rda.getAssetsXml(GameVersion.Anno7);
    writeRda(newer, [assets]);
    const second = rda.getAssetsXml(GameVersion.Anno7);
    assert.notStrictEqual(first, second);
    assert.strictEqual(fs.readFileSync(second, 'utf8'), 'data33.rda');
    fs.unlinkSync(newer);
    assert.strictEqual(rda.getAssetsXml(GameVersion.Anno7), first);
    writeRda(old, [assets, 'data/config/gui/texts_english.xml']);
    assert.notStrictEqual(rda.getAssetsXml(GameVersion.Anno7), first);
    assert.strictEqual(calls.length, 3);
  });

  test('leaves extracted folders untouched', () => {
    const { rda, calls } = harness(true);
    assert.strictEqual(rda.getAssetsXml(GameVersion.Anno7), path.join(root, assets));
    assert.strictEqual(calls.length, 0);
  });

  test('never reuses a failed partial extraction', () => {
    writeRda(path.join(root, 'data33.rda'), [assets]);
    const { rda, calls, fail } = harness();
    fail();
    assert.ok(!fs.existsSync(rda.getAssetsXml(GameVersion.Anno7)));
    assert.ok(!fs.existsSync(rda.getAssetsXml(GameVersion.Anno7)));
    assert.strictEqual(calls.length, 2);
    const cache = path.join(root, 'cache/rda7');
    assert.ok(fs.readdirSync(cache).every(folder => fs.readdirSync(path.join(cache, folder)).length === 0));
  });

  test('missing 117 archives produce a missing target without throwing', () => {
    const { rda } = harness();
    assert.ok(!fs.existsSync(rda.getAssetsXml(GameVersion.Anno8)));
  });

  test('partial archive sets do not imply that omitted vanilla graphics are missing', () => {
    writeRda(path.join(root, 'data33.rda'), [assets]);
    const mod = path.join(root, 'mod');
    fs.mkdirSync(mod);
    assert.deepStrictEqual(hasGraphicsFile([mod], 'data/graphics/building.cfg', root), []);
    assert.deepStrictEqual(hasGraphicsFile([mod], 'data/ui/icon.png', root), []);
    assert.ok(hasGraphicsFile([mod], 'data/my-mod/missing.cfg', root).length > 0);
  });
});
