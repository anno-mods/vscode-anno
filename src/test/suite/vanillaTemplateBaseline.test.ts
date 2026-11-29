/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import type { IAsset } from '../../anno/xml';
import { prepareVanillaAssets } from '../../data/vanillaTemplateBaseline';

suite('vanilla template baseline compatibility', () => {
  test('resolves forward chains once and terminates missing bases and cycles', () => {
    const assets: IAsset[] = [{ guid: '3', baseAsset: '2' }, { guid: '2', baseAsset: '1' }, { guid: '1', template: 'Factory' },
      { guid: '4', baseAsset: '5' }, { guid: '5', baseAsset: '4' }, { guid: '6', baseAsset: 'missing' }];
    prepareVanillaAssets(assets);
    assert.deepStrictEqual(assets.map(asset => asset.template), ['Factory', 'Factory', 'Factory', undefined, undefined, undefined]);
    assert.ok(assets.every(asset => asset.templateResolved));
  });
  test('version 1 resolved maps are applied without traversing inheritance', () => {
    const assets: IAsset[] = [{ guid: '1' }];
    Object.defineProperty(assets[0], 'baseAsset', { get() { throw new Error('Must not traverse the native baseline'); } });
    prepareVanillaAssets(assets, { '1': 'Factory' });
    assert.strictEqual(assets[0].template, 'Factory');
  });
  test('version 2 templates are accepted without traversing inheritance, including unresolved assets', () => {
    const assets: IAsset[] = [{ guid: '1', template: 'Factory' }, { guid: '2' }];
    for (const asset of assets) { Object.defineProperty(asset, 'baseAsset', { get() { throw new Error('Must not traverse the native baseline'); } }); }
    prepareVanillaAssets(assets, undefined, true);
    assert.strictEqual(assets[0].template, 'Factory');
    assert.strictEqual(assets[1].template, undefined);
    assert.ok(assets.every(asset => asset.templateResolved));
  });
});
