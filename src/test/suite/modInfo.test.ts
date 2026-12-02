/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { GameVersion, ModInfo, ModInfoCache } from '../../anno';

suite('dependency bundles', () => {
  let root: string;

  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-dependencies-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function read(game: GameVersion, dependencies: string[], extra: object = {}) {
    const configuration = {
      ModID: 'test', Anno: game,
      ...(game === GameVersion.Anno8
        ? { Dependencies: { Require: dependencies, LoadAfter: ['shared-resources'] } }
        : { ModDependencies: dependencies, LoadAfterIds: ['shared-resources'] }),
      ...extra
    };
    const file = path.join(root, 'modinfo.json');
    fs.writeFileSync(file, JSON.stringify(configuration));
    const modinfo = ModInfo.read(file)!;
    // Normalization must never rewrite the source configuration.
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), configuration);
    return modinfo;
  }

  function required(modinfo: ModInfo): string[] {
    return modinfo.game === GameVersion.Anno8 ? modinfo.getJson().Dependencies.Require : modinfo.getJson().ModDependencies;
  }

  for (const game of [GameVersion.Anno5, GameVersion.Anno7, GameVersion.Anno8]) {
    test(`Anno ${game}: bundles URL dependencies and resolves their IDs`, () => {
      const url = 'https://example.com/v1/shared-resources.zip';
      const modinfo = read(game, [url, 'existing-mod']);

      assert.deepStrictEqual(required(modinfo), ['shared-resources', 'existing-mod']);
      assert.deepStrictEqual(modinfo.getBundledDependencies(), [url]);
      assert.ok(modinfo.getAllDependencies().includes('shared-resources'));
      assert.ok(!modinfo.getAllDependencies().includes(url));
      assert.deepStrictEqual(modinfo.getRequiredLoadAfter(), ['shared-resources']);
    });

    test(`Anno ${game}: preserves explicit bundles without duplicating dependency URLs`, () => {
      const url = 'https://example.com/shared-resources.zip';
      const explicit = 'https://example.com/extra.zip';
      const modinfo = read(game, [url, url], { Development: { Bundle: [explicit, url], DeployPath: 'custom' } });

      assert.deepStrictEqual(modinfo.getBundledDependencies(), [explicit, url]);
      assert.strictEqual(modinfo.getDeploymentPath(), 'custom');
    });

    test(`Anno ${game}: supports signed URLs, local dependencies and legacy bundles`, () => {
      const url = 'http://example.com/v1/shared-resources.zip?token=example#download';
      const local = '../local-mod';
      const modinfo = read(game, [url, local], { bundle: ['https://example.com/extra.zip'] });

      assert.deepStrictEqual(required(modinfo), ['shared-resources', 'local-mod']);
      assert.deepStrictEqual(modinfo.getBundledDependencies(), ['https://example.com/extra.zip', url, local]);
    });

    test(`Anno ${game}: leaves ordinary dependency IDs unchanged`, () => {
      const modinfo = read(game, ['existing-mod']);

      assert.deepStrictEqual(required(modinfo), ['existing-mod']);
      assert.deepStrictEqual(modinfo.getBundledDependencies(), []);
      assert.strictEqual(modinfo.getJson().Development, undefined);
    });
  }
});

suite('modinfo cache', () => {
  let root: string;

  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-modinfo-cache-'));
    ModInfoCache.clear();
  });
  teardown(() => {
    ModInfoCache.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function write(folder: string, id: string, game = GameVersion.Anno8) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'modinfo.json'), JSON.stringify({ ModID: id, Anno: game }));
  }

  test('returns undefined for missing folders and files', () => {
    for (const file of [path.join(root, 'missing'), path.join(root, 'modinfo.json')]) {
      assert.strictEqual(ModInfo.read(file), undefined);
      assert.strictEqual(ModInfo.read(file, true), undefined);
    }
  });

  test('does not invent a metadata path for a fallback mod', () => {
    const fallback = ModInfo.read(root)!;
    assert.strictEqual(fallback.filename, undefined);
    assert.strictEqual(fallback.getModinfoPath(), root);
    assert.strictEqual(fallback.getModinfoPath(true), undefined);
  });

  for (const filename of ['modinfo.json', 'modinfo.jsonc']) {
    test(`returns the existing ${filename} path`, () => {
      const file = path.join(root, filename);
      fs.writeFileSync(file, '{"ModID":"test"}');
      assert.strictEqual(ModInfo.read(root, true)?.getModinfoPath(true), file);
    });
  }

  test('returns metadata on the first read and reuses it for the same key', () => {
    write(root, 'first');
    const first = ModInfoCache.read(root);

    assert.ok(first);
    assert.strictEqual(first.id, 'first');
    assert.strictEqual(first.game, GameVersion.Anno8);
    assert.strictEqual(ModInfoCache.read(root, false), first);
  });

  test('does not reuse metadata from another mod path', () => {
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    write(first, 'first', GameVersion.Anno7);
    write(second, 'second');

    assert.strictEqual(ModInfoCache.read(first)?.id, 'first');
    assert.strictEqual(ModInfoCache.read(second)?.id, 'second');
    assert.strictEqual(ModInfoCache.read(first)?.game, GameVersion.Anno7);
  });

  test('does not reuse a non-strict fallback for a strict read', () => {
    ModInfoCache.read(root, false);
    const fallback = ModInfoCache.read(root, false);
    assert.ok(fallback);
    assert.strictEqual(fallback.id, path.basename(root));

    assert.strictEqual(ModInfoCache.read(root, true), undefined);
  });

  test('does not reuse a strict miss for a non-strict read', () => {
    assert.strictEqual(ModInfoCache.read(root, true), undefined);
    const fallback = ModInfoCache.read(root, false);

    assert.ok(fallback);
    assert.strictEqual(fallback.id, path.basename(root));
  });

  test('caches absent metadata until cleared', () => {
    assert.strictEqual(ModInfoCache.read(root, true), undefined);
    write(root, 'created');
    assert.strictEqual(ModInfoCache.read(root, true), undefined);

    ModInfoCache.clear();
    assert.strictEqual(ModInfoCache.read(root, true)?.id, 'created');
  });

  test('reloads changed metadata after clearing the cache', () => {
    write(root, 'original');
    const original = ModInfoCache.read(root, true);
    assert.ok(original);
    write(root, 'changed');
    assert.strictEqual(ModInfoCache.read(root, true), original);

    ModInfoCache.clear();
    const changed = ModInfoCache.read(root, true);
    assert.ok(changed);
    assert.strictEqual(changed.id, 'changed');
    assert.notStrictEqual(changed, original);
  });
});
