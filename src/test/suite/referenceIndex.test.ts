import * as assert from 'assert';
import { getReferenceCandidates } from '../../data/referenceIndex';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadataModel';
import type { IAsset } from '../../anno/xml';
import { parseAssetSymbols } from '../../data/symbolIndex';

const metadata: AssetMetadata = {
  templates: new Map([
    ['Product', { name: 'Product', properties: ['Standard', 'Product'] }],
    ['Factory', { name: 'Factory', properties: ['Standard', 'Factory'] }],
    ['RewardPool', { name: 'RewardPool', properties: ['Standard', 'RewardPool'] }],
    ['CustomProduct', { name: 'CustomProduct', properties: ['Standard', 'Product'], modded: true }]
  ]), properties: new Map(), datasets: new Map()
};
const field = (options: Partial<FieldDefinition> = {}): FieldDefinition => ({ name: 'Reference', dataType: 'Asset', children: [], ...options });
const guids = (assets: IAsset[]) => assets.map(asset => asset.guid).sort();

suite('indexed GUID reference compatibility', () => {
  test('selects declared properties, asset-added and inherited capabilities without including unrelated vanilla', () => {
    const symbols = new Map<string, IAsset>([
      ['1', { guid: '1', template: 'Product' }], ['2', { guid: '2', template: 'Factory' }],
      ['3', { guid: '3', template: 'Factory', properties: ['Product'] }],
      ['4', { guid: '4', baseAsset: '3' }], ['5', { guid: '5', template: 'UnknownMod', modName: 'my-mod' }],
      ['6', { guid: '6', template: 'CustomProduct', modName: 'my-mod' }]
    ]);
    const result = getReferenceCandidates(metadata, symbols, field({ neededProperty: 'Product' }));
    assert.deepStrictEqual(guids(result.compatible), ['1', '3', '4', '6']);
    assert.deepStrictEqual(result.uncertain.map(entry => entry.asset.guid), ['5']);
    assert.strictEqual(result.excludedCount, 1);
    assert.strictEqual(getReferenceCandidates(metadata, symbols, field({ neededProperty: 'Product' })), result, 'query is cached');
  });

  test('nominal restrictions retain mod templates as uncertain rather than broadening to every vanilla asset', () => {
    const symbols = new Map<string, IAsset>([
      ['1', { guid: '1', template: 'Product' }], ['2', { guid: '2', template: 'Factory', modName: 'my-mod' }],
      ['3', { guid: '3', template: 'CustomProduct', modName: 'my-mod' }], ['4', { guid: '4', template: 'UnknownMod', modName: 'my-mod' }]
    ]);
    const result = getReferenceCandidates(metadata, symbols, field({ allowedTemplates: ['Product'] }));
    assert.deepStrictEqual(guids(result.compatible), ['1']);
    assert.deepStrictEqual(result.uncertain.map(entry => entry.asset.guid).sort(), ['3', '4']);
    assert.strictEqual(result.excludedCount, 1);
    assert.strictEqual(getReferenceCandidates(metadata, symbols, field(), { all: true }).compatible.length, 4);
  });

  test('resolves transitive pool links and preserves mixed, unresolved and cyclic pools', () => {
    const symbols = new Map<string, IAsset>([
      ['1', { guid: '1', template: 'Product' }], ['2', { guid: '2', template: 'Factory' }],
      ['3', { guid: '3', template: 'RewardPool', poolTargets: ['1'] }],
      ['4', { guid: '4', template: 'RewardPool', poolTargets: ['3'] }],
      ['5', { guid: '5', template: 'RewardPool', poolTargets: ['1', '2'] }],
      ['6', { guid: '6', template: 'RewardPool', poolTargets: ['2'] }],
      ['7', { guid: '7', template: 'RewardPool', poolTargets: ['8'] }],
      ['8', { guid: '8', template: 'RewardPool', poolTargets: ['7'] }],
      ['9', { guid: '9', template: 'RewardPool' }]
    ]);
    const result = getReferenceCandidates(metadata, symbols, field({ neededProperty: 'Product' }));
    assert.deepStrictEqual(guids(result.compatible), ['1', '3', '4']);
    assert.deepStrictEqual(result.uncertain.map(entry => entry.asset.guid).sort(), ['5', '7', '8', '9']);
    assert.strictEqual(result.excludedCount, 2);
  });


  test('base-template capabilities and exact mod patch targets stay discoverable', () => {
    const symbols = new Map<string, IAsset>([
      ['1', { guid: '1', template: 'Product' }],
      ['2', { guid: '2', template: 'Factory', baseAsset: '1' }],
      ['3', { guid: '3', template: 'Factory', capabilitiesUncertain: true }],
      ['4', { guid: '4', template: 'Product', capabilitiesUncertain: true }],
      ['5', { guid: '5', template: 'Factory', baseAsset: '3' }]
    ]);
    const result = getReferenceCandidates(metadata, symbols, field({ neededProperty: 'Product' }));
    assert.deepStrictEqual(guids(result.compatible), ['1', '2']);
    assert.deepStrictEqual(result.uncertain.map(entry => entry.asset.guid).sort(), ['3', '4', '5']);
  });

  test('new source or metadata snapshots invalidate indexes and do not leak custom templates', () => {
    const symbols = new Map<string, IAsset>([['1', { guid: '1', template: 'CustomProduct' }]]);
    assert.strictEqual(getReferenceCandidates(metadata, symbols, field({ neededProperty: 'Product' })).compatible.length, 1);
    const other = { ...metadata, templates: new Map([['CustomProduct', { name: 'CustomProduct', properties: ['Factory'], modded: true }]]) };
    assert.strictEqual(getReferenceCandidates(other, symbols, field({ neededProperty: 'Product' })).compatible.length, 0);
  });

  test('an incomplete effective template schema retains otherwise excluded vanilla as uncertain', () => {
    const symbols = new Map<string, IAsset>([
      ['1', { guid: '1', template: 'Product' }],
      ['2', { guid: '2', template: 'Factory' }],
      ['3', { guid: '3', template: 'UnknownMod', modName: 'my-mod' }]
    ]);
    const incomplete = { ...metadata, templatesUncertain: true };
    for (const restriction of [field({ neededProperty: 'Product' }), field({ allowedTemplates: ['Product'] })]) {
      const result = getReferenceCandidates(incomplete, symbols, restriction);
      assert.deepStrictEqual(result.compatible, [], 'the unavailable overlay may also remove formerly matching properties');
      assert.deepStrictEqual(result.uncertain.map(entry => entry.asset.guid).sort(), ['1', '2', '3']);
      assert.strictEqual(result.excludedCount, 0);
      assert.strictEqual(getReferenceCandidates(incomplete, symbols, restriction), result, 'fallback result is cached');
    }
    const complete = getReferenceCandidates(metadata, symbols, field({ neededProperty: 'Product' }));
    assert.deepStrictEqual(guids(complete.compatible), ['1']);
    assert.deepStrictEqual(complete.uncertain.map(entry => entry.asset.guid), ['3']);
    assert.strictEqual(complete.excludedCount, 1, 'an individual unknown mod template does not broaden vanilla selection');
  });

  test('streaming headers retain properties and pool targets including Asset-named GUID leaves', () => {
    const assets = parseAssetSymbols('<AssetList><Asset><Template>AssetPool</Template><Values><Standard><GUID>1</GUID><Name>Pool</Name></Standard><AssetPool><AssetList><Item><Asset>15</Asset></Item></AssetList></AssetPool><Extra/></Values></Asset><Asset><Template>RewardPool</Template><Values><Standard><GUID>2</GUID></Standard><RewardPool><ItemsPool><Item><ItemLink>1</ItemLink><Weight>50</Weight></Item></ItemsPool></RewardPool></Values></Asset></AssetList>');
    assert.deepStrictEqual(assets[0].properties, ['Standard', 'AssetPool', 'Extra']);
    assert.deepStrictEqual(assets[0].poolTargets, ['15']);
    assert.deepStrictEqual(assets[1].poolTargets, ['1']);
  });
});
