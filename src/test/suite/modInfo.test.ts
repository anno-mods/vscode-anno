/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { GameVersion, ModInfo } from '../../anno';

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

  for (const game of [GameVersion.Anno7, GameVersion.Anno8]) {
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
