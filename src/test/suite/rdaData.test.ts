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

suite('game data routing', () => {
  const assets = 'data/config/export/main/asset/assets.xml';
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno game data ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function harness(extracted = false) {
    const calls: { source: string; relative: string; version: number; external: string }[] = [], jobs: any[] = [];
    const logs: string[] = [];
    const database = { assets: [{ guid: '1' }], metadata: { templates: new Map(), properties: new Map(), datasets: new Map() }, durationMs: 1, cacheHit: false };
    let fail = false;
    const filename = require.resolve('../../data/rda'), localRequire = createRequire(filename);
    const exports = {} as typeof import('../../data/rda');
    const read = (external: string, version: number, source: string, relative: string) => {
      relative = relative.replace(/\\/g, '/'); calls.push({ external, version, source, relative });
      if (fail) { throw new Error('Cannot read game file'); }
      const file = path.join(root, 'mock-native-files', relative);
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, relative);
      return file;
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, require: (name: string) => ({
        vscode: {},
        '../editor': { getGamePath: () => root, isGamePathExtracted: () => extracted, getGamePathSetting: () => 'rdaFolder' },
        '../utils/logger': { error() {}, log(message: string) { logs.push(message); } },
        './gameDataWorkerClient': { runGameDataJob(job: any) { jobs.push(job); return Promise.resolve(database); } },
        '../tools/nativeGameData': { resolveGameTarget: read }
      } as Record<string, unknown>)[name] ?? localRequire(name)
    }, { filename });
    exports.init({ globalStorageUri: { fsPath: path.join(root, 'cache') }, asAbsolutePath: (p: string) => p } as any);
    return { rda: exports, calls, jobs, database, logs, fail: () => { fail = true; } };
  }

  test('symbol and metadata consumers share one combined source request and snapshot', async () => {
    writeRda(path.join(root, 'data33.rda'), [assets]);
    const { rda, jobs, database, logs } = harness();
    const symbols = rda.getDatabaseAsync(GameVersion.Anno7), metadata = rda.getDatabaseAsync(GameVersion.Anno7);
    assert.strictEqual(symbols, metadata); assert.strictEqual(jobs.length, 1);
    assert.strictEqual(jobs[0].type, 'database');
    assert.strictEqual((await symbols)!.assets, database.assets);
    assert.strictEqual((await metadata)!.metadata, database.metadata);
    assert.strictEqual(await rda.getDatabaseAsync(GameVersion.Anno7), database);
    assert.strictEqual(jobs.length, 1);
    assert.strictEqual(logs.length, 1, 'shared and cached requests do not repeat source summaries');
    assert.ok(logs[0].startsWith(`read Anno 1800 GUIDs from '${root}': 1 GUIDs (read: `));
    writeRda(path.join(root, 'data34.rda'), [assets]);
    database.cacheHit = true;
    await rda.getDatabaseAsync(GameVersion.Anno7);
    assert.strictEqual(jobs.length, 2, 'source changes issue one new combined request');
    assert.strictEqual(logs.length, 2);
    assert.ok(logs[1].includes('(cache read: '));
  });

  test('routes patch targets through annomod with the explicit game and source root', () => {
    const { rda, calls } = harness();
    for (const [patch, relative, version] of [
      ['assets.xml', assets, GameVersion.Anno7],
      ['texts_english.xml', 'data/config/gui/texts_english.xml', GameVersion.Anno7],
      ['templates.xml', 'data/base/config/export/templates.xml', GameVersion.Anno8],
      ['data/infotips/export.bin.xml', 'data/infotips/export.bin', GameVersion.Anno8]
    ] as const) {
      assert.strictEqual(fs.readFileSync(rda.getPatchTarget(patch, version) as string, 'utf8'), relative);
      assert.strictEqual(calls[calls.length - 1].source, root);
      assert.strictEqual(calls[calls.length - 1].version, version);
      assert.strictEqual(calls[calls.length - 1].external, './external');
    }
  });

  test('routes 2070 main, DLC, include and binary targets without the 1800 layout', () => {
    const { rda, calls } = harness(), mod = path.join(root, 'mod');
    for (const [file, expected] of [
      ['modinfo.json', 'data/config/game/assets.xml'],
      ['data/config/game/assets.xml', 'data/config/game/assets.xml'],
      ['data/config/dlc_01/assets.xml', 'data/config/dlc_01/assets.xml'],
      ['data/config/game/templates.xml', 'data/config/game/templates.xml'],
      ['data/fragments/part.include.xml', 'data/config/game/assets.xml'],
      ['data/graphics/test.cfg.xml', 'data/graphics/test.cfg']
    ]) {
      rda.getPatchTarget(path.join(mod, file), GameVersion.Anno5, mod);
      assert.strictEqual(calls[calls.length - 1].relative, expected);
      assert.strictEqual(calls[calls.length - 1].version, 5);
    }
  });

  test('invalidates extracted 2070 data when linked exports or localization change', () => {
    const { rda } = harness(true);
    const asset = path.join(root, 'data/config/game/assets.xml');
    const text = path.join(root, 'data/loca/eng/txt/interface.txt');
    fs.mkdirSync(path.dirname(asset), { recursive: true }); fs.writeFileSync(asset, '<AssetList/>');
    const first = rda.sourceRevision(GameVersion.Anno5);
    fs.mkdirSync(path.dirname(text), { recursive: true }); fs.writeFileSync(text, '123=City');
    const second = rda.sourceRevision(GameVersion.Anno5);
    assert.notStrictEqual(first, second);
    fs.writeFileSync(text, '123=Changed City');
    assert.notStrictEqual(second, rda.sourceRevision(GameVersion.Anno5));
  });

  test('resolves generic XML and binary XML patches relative to the mod root (#60)', () => {
    const { rda, calls } = harness();
    const mod = path.join(root, 'mod');
    for (const version of [GameVersion.Anno7, GameVersion.Anno8]) {
      for (const relative of ['data/config/engine/camera.xml', 'data/graphics/test.cfg.xml', 'data/graphics/test.fc.xml']) {
        const expected = relative.endsWith('.cfg.xml') || relative.endsWith('.fc.xml') ? relative.slice(0, -4) : relative;
        rda.getPatchTarget(path.join(mod, relative), version, mod);
        assert.strictEqual(calls[calls.length - 1].relative, expected);
      }
      for (const relative of ['modinfo.json', 'data/config/export/main/asset/assets_part.xml', 'data/fragments/part.include.xml']) {
        rda.getPatchTarget(path.join(mod, relative), version, mod);
        assert.strictEqual(calls[calls.length - 1].relative,
          version === GameVersion.Anno8 ? 'data/base/config/export/assets.xml' : assets);
      }
    }
  });

  test('leaves extracted folders untouched', () => {
    const { rda, calls } = harness(true);
    assert.strictEqual(rda.getAssetsXml(GameVersion.Anno7), path.join(root, assets));
    assert.strictEqual(calls.length, 0);
  });

  for (const version of [GameVersion.Anno7, GameVersion.Anno8]) {
    test(`game ${version} invalidates extracted symbol names when only English localization changes`, async () => {
      const { rda, jobs } = harness(true);
      const relative = version === GameVersion.Anno8 ? 'data/base/config/gui/texts_english.xml' : 'data/config/gui/texts_english.xml';
      const file = path.join(root, relative);
      const original = rda.sourceRevision(version);
      await rda.getDatabaseAsync(version);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '<TextExport/>');
      assert.notStrictEqual(rda.sourceRevision(version), original);
      const created = rda.sourceRevision(version);
      await rda.getDatabaseAsync(version);
      assert.strictEqual(jobs.length, 2);
      fs.writeFileSync(file, '<TextExport>changed</TextExport>');
      assert.notStrictEqual(rda.sourceRevision(version), created);
      await rda.getDatabaseAsync(version);
      assert.strictEqual(jobs.length, 3);
      fs.unlinkSync(file);
      assert.strictEqual(rda.sourceRevision(version), original);
    });
  }

  test('reports unavailable archive targets without throwing or returning partial output', () => {
    const { rda, calls, fail } = harness(); fail();
    assert.ok(!fs.existsSync(rda.getAssetsXml(GameVersion.Anno7) as string));
    assert.ok(!fs.existsSync(rda.getAssetsXml(GameVersion.Anno8) as string));
    assert.strictEqual(calls.length, 2);
  });

  test('partial archive sets do not imply that omitted vanilla graphics are missing', () => {
    writeRda(path.join(root, 'data33.rda'), [assets]);
    const mod = path.join(root, 'mod'); fs.mkdirSync(mod);
    assert.deepStrictEqual(hasGraphicsFile([mod], 'data/graphics/building.cfg', root), []);
    assert.deepStrictEqual(hasGraphicsFile([mod], 'data/ui/icon.png', root), []);
    assert.ok(hasGraphicsFile([mod], 'data/my-mod/missing.cfg', root).length > 0);
  });
});
