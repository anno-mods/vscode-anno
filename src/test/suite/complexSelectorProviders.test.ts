/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadata';
import { resolveSelectorContexts } from '../../languages/xml/selectorPaths';

const field = (name: string, dataType: string, extra: Partial<FieldDefinition> = {}): FieldDefinition => ({ name, dataType, children: [], ...extra });
// Verbatim selectors from [Shared] One Step Influence, including its predicates.
const costPath = "//Cost[(InfluenceCostType='Townhall' or InfluenceCostType='GuildHouse' or InfluenceCostType='HarborOffice') and not(InfluenceCostPoints)]";
const influencePath = "/Values/InfluenceFeature/InfluenceConfig/*[(self::GuildHouse and not(InfluenceCosts='0')) or (self::Townhall and not(InfluenceCosts='0')) or (self::HarborOffice and not(InfluenceCosts='0'))]";
const metadata: AssetMetadata = {
  templates: new Map([['Feature', { name: 'Feature', properties: ['Standard', 'InfluenceFeature', 'Cost', 'Variants'] }],
    ['InfoTip', { name: 'InfoTip', properties: ['InfoTip'] }], ['Text', { name: 'Text', properties: ['Text'] }]]),
  properties: new Map([
    ['Standard', { name: 'Standard', fields: [field('GUID', 'Integer'), field('Name', 'String')] }],
    ['Cost', { name: 'Cost', fields: [field('InfluenceCostType', 'Choice', { dataSet: 'InfluenceUsage' }), field('InfluenceCostPoints', 'Integer')] }],
    ['InfluenceFeature', { name: 'InfluenceFeature', fields: [field('InfluenceConfig', 'Array', { dataSet: 'InfluenceUsage', children: [
      field('FreeAmount', 'Integer'), field('InfluenceCosts', 'Float'), field('SubCategoryName', 'Text', { neededProperty: 'Text' }),
      field('SubCategoryInfotip', 'Asset', { neededProperty: 'InfoTip' })] })] }],
    ['Variants', { name: 'Variants', fields: [field('First', 'Struct', { children: [field('Mixed', 'Asset'), field('Choice', 'Boolean'), field('OnlyFirst', 'Integer'), field('Target', 'Asset', { neededProperty: 'InfoTip' })] }),
      field('Second', 'Struct', { children: [field('Mixed', 'Integer'), field('Choice', 'String'), field('OnlySecond', 'Integer'), field('Target', 'Asset', { neededProperty: 'Text' })] })] }],
    ['OpenVariants', { name: 'OpenVariants', fields: [field('Known', 'Struct', { children: [field('KnownChild', 'Integer')] }), field('Open', 'Struct', { childrenComplete: false })] }],
    ['InfoTip', { name: 'InfoTip', fields: [] }], ['Text', { name: 'Text', fields: [] }]
  ]), datasets: new Map([['InfluenceUsage', ['GuildHouse', 'Townhall', 'HarborOffice', 'Military']]])
};
function load(relative: string, overrides: Record<string, unknown>) {
  const filename = require.resolve(relative), localRequire = createRequire(filename), exports: any = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, setTimeout, clearTimeout,
    require: (name: string) => name in overrides ? overrides[name] : localRequire(name) }, { filename });
  return exports;
}
function harness(registry: AssetMetadata | null = metadata) {
  class Position { constructor(public line: number, public character: number) {} }
  class Range { constructor(public start: Position, public end: Position) {} }
  let allocations = 0, symbolViews = 0;
  const symbols = new Map([['1', { guid: '1', name: 'Tooltip', template: 'InfoTip' }], ['2', { guid: '2', name: 'Label', template: 'Text' }]]);
  const SymbolRegistry = { ensureLoaded: async () => {}, all: () => { symbolViews++; return symbols; },
    resolve: (guid: string) => guid === '140797' ? { guid, template: 'Feature' } : undefined };
  const context = load('../../languages/xml/assetContext', {
    '../../editor/modContext': { getForDocument: () => ({ version: 7 }) }, '../../data/symbols': { SymbolRegistry }
  });
  const vscode = { Position, Range, CompletionItem: class { constructor(public label: any, public kind: any) { allocations++; } }, CompletionItemKind: { Value: 12, Property: 9, Event: 23 },
    Hover: class { constructor(public contents: any, public range: any) {} }, MarkdownString: class { constructor(public value: string) {} }, SnippetString: class { constructor(public value: string) {} } };
  const overrides = { vscode, './assetContext': context, '../../data/symbols': { SymbolRegistry }, '../../anno': { GameVersion: { Auto: 0 } },
    '../../data/assetMetadata': { getAssetMetadata: async () => registry ?? undefined }, '../../editor/modContext': { getForDocument: () => ({ version: 7 }) },
    '../../editor': { getGamePath: () => '/fixture/game' }, '../../utils/logger': { warn() {} } };
  const search = load('../../languages/xml/searchAllAssets', overrides);
  const completion = load('../../languages/xml/assetCompletion', { ...overrides, './searchAllAssets': search });
  const validation = load('../../languages/xml/assetValidation', overrides);
  const annotations = load('../../languages/xml/decorations', { ...overrides, '../../anno/xml/assets': {}, '../../editor/formats': {} });
  const document = (text: string) => {
    const cursor = text.indexOf('|'); text = text.replace('|', '');
    const doc = { fileName: '/fixture/assets.xml', getText: (range?: Range) => range ? text.slice(range.start.character, range.end.character) : text,
      offsetAt: (position: Position) => position.character, positionAt: (offset: number) => new Position(0, offset) };
    return { doc, position: new Position(0, cursor < 0 ? text.length : cursor) };
  };
  return {
    symbols, get allocations() { return allocations; }, get symbolViews() { return symbolViews; },
    candidates: (source: string) => { const { doc, position } = document(source); return resolveSelectorContexts(metadata, context.resolveAssetContext(doc, doc.offsetAt(position))); },
    complete: async (source: string) => { const { doc, position } = document(source); return completion.provideAssetCompletionItems(doc, position); },
    hover: async (source: string) => { const { doc, position } = document(source); return completion.provideAssetHover(doc, position); },
    validate: (source: string) => validation.collectAssetProblems(document(source).doc, registry ?? undefined),
    targets: (source: string) => annotations.collectGuidAnnotationTargets(document(source).doc, registry ?? undefined)
  };
}
const patch = (path: string, body: string, guid = '') => `<ModOps><ModOp Type="merge" ${guid ? `GUID="${guid}" ` : ''}Path="${path}">${body}</ModOp></ModOps>`;
const labels = (items: any[]) => Array.from(items, item => typeof item.label === 'string' ? item.label : item.label.label);
const codes = (items: any[]) => Array.from(items, item => item.code);

suite('complex selector metadata providers', () => {
  test('actual selectors resolve their schema locations without looking up game asset contents', () => {
    const h = harness();
    const cost = h.candidates(patch(costPath, '<InfluenceCostPoints>|</InfluenceCostPoints>'));
    assert.strictEqual(cost.complete, true);
    assert.deepStrictEqual(Array.from(cost.contexts, item => [item.propertyName, ...item.fieldPath]), [['Cost', 'InfluenceCostPoints']]);
    const influence = h.candidates(patch(influencePath, '<FreeAmount>|</FreeAmount>', '140797'));
    assert.strictEqual(influence.complete, true);
    assert.deepStrictEqual(Array.from(influence.contexts, item => [item.propertyName, ...item.fieldPath]).sort(), ['GuildHouse', 'Townhall', 'HarborOffice'].map(name => ['InfluenceFeature', 'InfluenceConfig', name, 'FreeAmount']).sort());
  });
  test('One Step Influence descendant Cost retains child, choice and scalar metadata', async () => {
    const h = harness();
    assert.deepStrictEqual(labels(await h.complete(patch(costPath, '<|'))).sort(), ['InfluenceCostPoints', 'InfluenceCostType']);
    assert.deepStrictEqual(labels(await h.complete(patch(costPath, '<InfluenceCostType>|</InfluenceCostType>'))), ['GuildHouse', 'Townhall', 'HarborOffice', 'Military']);
    assert.deepStrictEqual(labels(await h.complete(patch(costPath, '<InfluenceCostPoints>|</InfluenceCostPoints>'))), []);
    assert.ok((await h.hover(patch(costPath, '<InfluenceCostPoints>2|0</InfluenceCostPoints>'))).contents.value.includes('Integer'));
    assert.ok(codes(h.validate(patch(costPath, '<InfluenceCostPoints>invalid</InfluenceCostPoints>'))).includes('asset-invalid-value'));
    assert.ok(codes(h.validate(patch(costPath, '<Typo/>'))).includes('asset-unknown-field'));
    assert.deepStrictEqual(Array.from(h.targets(patch(costPath, '<InfluenceCostPoints>15</InfluenceCostPoints>')), (target: any) => target.kind), []);
  });
  test('One Step Influence array wildcard retains numeric fields and validates the patch', async () => {
    const h = harness();
    assert.deepStrictEqual(labels(await h.complete(patch(influencePath, '<|', '140797'))).sort(), ['FreeAmount', 'InfluenceCosts', 'SubCategoryInfotip', 'SubCategoryName']);
    assert.deepStrictEqual(labels(await h.complete(patch(influencePath, '<FreeAmount>|</FreeAmount>', '140797'))), []);
    assert.ok((await h.hover(patch(influencePath, '<InfluenceCosts>1|</InfluenceCosts>', '140797'))).contents.value.includes('Float'));
    assert.deepStrictEqual(codes(h.validate(patch(influencePath, '<InfluenceCosts>1</InfluenceCosts><FreeAmount>20</FreeAmount>', '140797'))), []);
    assert.ok(codes(h.validate(patch(influencePath, '<FreeAmount>bad</FreeAmount>', '140797'))).includes('asset-invalid-value'));
  });
  test('same wildcard path drives filtered GUID completion, hover and annotation', async () => {
    const h = harness();
    const items = await h.complete(patch(influencePath, '<SubCategoryInfotip>|</SubCategoryInfotip>', '140797'));
    assert.ok(labels(items).includes('Tooltip')); assert.ok(!labels(items).includes('Label'));
    assert.ok(labels(items).includes('Search all assets…'));
    assert.ok((await h.hover(patch(influencePath, '<SubCategoryInfotip>|</SubCategoryInfotip>', '140797'))).contents.value.includes('Asset'));
    const targets = h.targets(patch(influencePath, '<SubCategoryInfotip>1</SubCategoryInfotip><FreeAmount>2</FreeAmount>', '140797'));
    assert.deepStrictEqual(Array.from(targets.filter((target: any) => target.kind === 'reference'), (target: any) => target.guid), ['1']);
  });
  test('SubCategoryInfotip excludes pools containing infotips unless their own properties match', async () => {
    const registry = { ...metadata, templates: new Map(metadata.templates) };
    registry.templates.set('AssetPool', { name: 'AssetPool', properties: ['Standard', 'AssetPool'] });
    registry.templates.set('CustomInfoPool', { name: 'CustomInfoPool', properties: ['Standard', 'AssetPool', 'InfoTip'], modded: true });
    const h = harness(registry);
    h.symbols.set('3', { guid: '3', name: 'TooltipPool', template: 'AssetPool', poolTargets: ['1'] } as any);
    h.symbols.set('4', { guid: '4', name: 'DynamicPool', template: 'AssetPool', poolTargetsUncertain: true } as any);
    h.symbols.set('5', { guid: '5', name: 'OwnInfoTipPool', template: 'CustomInfoPool', modName: 'my-mod' } as any);
    const items = await h.complete(patch(influencePath, '<SubCategoryInfotip>|</SubCategoryInfotip>', '140797'));
    assert.deepStrictEqual(Array.from(items.filter((item: any) => /^\d+$/.test(item.insertText ?? '')), (item: any) => item.insertText).sort(), ['1', '5']);
    assert.ok(labels(items).includes('Search all assets…'), 'excluded pools remain reachable through explicit all-assets search');
    const exact = await h.complete(patch(influencePath, '<SubCategoryInfotip>3|</SubCategoryInfotip>', '140797'));
    assert.ok(exact.find((item: any) => item.insertText === '3')?.detail.includes('Exact GUID'), 'an explicit GUID remains available without claiming compatibility');
  });
  test('attribute predicates with slash/brackets do not change metadata location', async () => {
    const path = "/Values/InfluenceFeature/InfluenceConfig/*[@Name='a/b[c]' and not(@Disabled='1')]";
    assert.ok((await harness().hover(patch(path, '<FreeAmount>|</FreeAmount>', '140797'))).contents.value.includes('Integer'));
  });
  test('ambiguous child paths offer a union without rejecting a valid alternative', async () => {
    const h = harness(), path = '/Values/Variants/*';
    assert.deepStrictEqual(labels(await h.complete(patch(path, '<|'))).sort(), ['Choice', 'Mixed', 'OnlyFirst', 'OnlySecond', 'Target']);
    assert.ok(!codes(h.validate(patch(path, '<OnlyFirst>3</OnlyFirst><Choice>free text</Choice>'))).includes('asset-invalid-value'));
    assert.ok(!codes(h.validate(patch(path, '<OnlyFirst>3</OnlyFirst>'))).includes('asset-unknown-field'));
    assert.ok(codes(h.validate(patch(path, '<Unknown/>'))).includes('asset-unknown-field'));
    assert.deepStrictEqual(labels(await h.complete(patch(path, '<Choice>|</Choice>'))), [], 'Boolean values are not definitive for a Boolean/String ambiguity');
  });
  test('mixed reference and numeric candidates do not trigger GUID suggestions or annotations', async () => {
    const h = harness(), path = '/Values/Variants/*';
    assert.deepStrictEqual(labels(await h.complete(patch(path, '<Mixed>|</Mixed>'))), []);
    assert.deepStrictEqual(Array.from(h.targets(patch(path, '<Mixed>1</Mixed>')), (target: any) => target.guid), []);
    assert.ok(!codes(h.validate(patch(path, '<Mixed>2</Mixed>'))).includes('asset-invalid-value'));
  });
  test('reference restrictions across candidates retain either valid target', async () => {
    const items = await harness().complete(patch('/Values/Variants/*', '<Target>|</Target>'));
    assert.ok(labels(items).includes('Tooltip')); assert.ok(labels(items).includes('Label'));
  });
  test('GUID completion retains distinct assets with identical display names and one search action', async () => {
    const h = harness(); h.symbols.set('3', { guid: '3', name: 'Tooltip', template: 'InfoTip' });
    const items = await h.complete(patch(influencePath, '<SubCategoryInfotip>|</SubCategoryInfotip>', '140797'));
    assert.ok(items.some((item: any) => item.insertText === '1'));
    assert.ok(items.some((item: any) => item.insertText === '3'));
    assert.strictEqual(items.filter((item: any) => item.command?.command === 'anno-modding-tools.searchAllAssets').length, 1);
  });
  test('repeated wildcard reference definitions share symbol traversal and completion allocations', async () => {
    const h = harness();
    const items = await h.complete(patch(influencePath, '<SubCategoryInfotip>|</SubCategoryInfotip>', '140797'));
    assert.strictEqual(h.symbolViews, 1, 'one symbol view for a single completion request');
    assert.ok(h.allocations <= items.length + 1, 'avoid a full result allocation for each wildcard candidate');
  });
  test('open schema candidates prevent false unknown-child diagnostics', () => {
    assert.ok(!codes(harness().validate(patch('/Values/OpenVariants/*', '<NewChild>3</NewChild>'))).includes('asset-unknown-field'));
  });
  test('missing metadata and malformed paths do not guess GUID fields', async () => {
    const h = harness(null);
    assert.deepStrictEqual(labels(await h.complete(patch(influencePath, '<SubCategoryInfotip>|</SubCategoryInfotip>', '140797'))), []);
    const badPath = '/Values/InfluenceFeature/InfluenceConfig/*[not(@Flag';
    assert.deepStrictEqual(labels(await harness().complete(patch(badPath, '<SubCategoryInfotip>|</SubCategoryInfotip>', '140797'))), []);
    assert.deepStrictEqual(Array.from(harness().targets(patch(badPath, '<SubCategoryInfotip>1</SubCategoryInfotip>')), (target: any) => target.guid), []);
  });
});
