/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadata';
import { childFields, fieldAtPath, valueProblem } from '../../languages/xml/assetRules';
import { parseAssetPatchTargets } from '../../data/symbolIndex';
import { withModFields } from '../../data/modFieldMetadata';

function definition(name: string, dataType: string, extra: Partial<FieldDefinition> = {}): FieldDefinition {
  return { name, dataType, children: [], ...extra };
}
const metadata: AssetMetadata = {
  templates: new Map([['Factory', { name: 'Factory', properties: ['Standard', 'Factory'] }], ['Product', { name: 'Product', properties: ['Standard', 'Product'] }]]),
  properties: new Map([
    ['Standard', { name: 'Standard', fields: [definition('GUID', 'Integer'), definition('Name', 'String')] }],
    ['Factory', { name: 'Factory', fields: [definition('Enabled', 'Boolean'), definition('Amount', 'Integer', { min: 0, max: 100, defaultValue: '10' }),
      definition('Mode', 'Choice', { dataSet: 'Mode' }), definition('Modes', 'Flags', { dataSet: 'Mode' }),
      definition('Input', 'Asset', { neededProperty: 'Product' }), definition('Nested', 'AutoCreateAsset', { allowedTemplates: ['Product'] }),
      definition('Inputs', 'Vector', { children: [definition('Amount', 'Integer')] }),
      definition('ByMode', 'Array', { dataSet: 'Mode', children: [definition('Amount', 'Integer')] })] }],
    ['Product', { name: 'Product', fields: [definition('Price', 'Integer')] }]
  ]),
  datasets: new Map([['Mode', ['Fast', 'Slow']]])
};

function load(relative: string, overrides: Record<string, unknown>) {
  const filename = require.resolve(relative);
  const localRequire = createRequire(filename);
  const exports = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
    require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
  }, { filename });
  return exports as any;
}

function harness(game = 7, registry: AssetMetadata | null = metadata, cold = false,
  options: { load?: () => Promise<void>; source?: () => string } = {}) {
  class Position { constructor(public line: number, public character: number) {} }
  class Range { constructor(public start: Position, public end: Position) {} }
  class CompletionItem { constructor(public label: any, public kind: any) {} }
  let symbolResolutions = 0;
  let loaded = !cold;
  const symbols = new Map([
    ['1', { guid: '1', name: 'Bread', template: 'Product' }],
    ['2', { guid: '2', name: 'Bakery', template: 'Factory' }]
  ]);
  const SymbolRegistry = { ensureLoaded: async () => { await options.load?.(); loaded = true; }, all: (version: number) => { assert.strictEqual(version, game); return symbols; }, resolve: (guid: string, version: number) => {
    symbolResolutions++; assert.strictEqual(version, game); return loaded ? symbols.get(guid) : undefined;
  } };
  const context = load('../../languages/xml/assetContext', {
    '../../editor/modContext': { getForDocument: () => ({ version: game }) }, '../../data/symbols': { SymbolRegistry }
  });
  const vscode = { Position, Range, CompletionItem, CompletionItemKind: { Value: 12, Property: 9, Event: 23 },
    Hover: class { constructor(public contents: any, public range: any) {} },
    MarkdownString: class { constructor(public value: string) {} }, SnippetString: class { constructor(public value: string) {} } };
  const overrides = { vscode, './assetContext': context, '../../editor': { getGamePath: () => options.source?.() ?? '/game' }, '../../utils/logger': { warn() {} }, '../../anno': { GameVersion: { Auto: 0 } },
    '../../data/assetMetadata': { getAssetMetadata: async () => registry ?? undefined }, '../../data/symbols': { SymbolRegistry },
    '../../editor/modContext': { getForDocument: () => ({ version: game }) } };
  const search = load('../../languages/xml/searchAllAssets', overrides);
  const completion = load('../../languages/xml/assetCompletion', { ...overrides, './searchAllAssets': search });
  const validation = load('../../languages/xml/assetValidation', overrides);
  function document(source: string) {
    const cursor = source.indexOf('|');
    source = source.replace('|', '');
    const lineStarts = [0, ...Array.from(source.matchAll(/\n/g), match => match.index! + 1)];
    const positionAt = (offset: number) => {
      let line = lineStarts.length - 1;
      while (line > 0 && lineStarts[line] > offset) { line--; }
      return new Position(line, offset - lineStarts[line]);
    };
    const doc = { getText: (range?: Range) => range ? source.slice(lineStarts[range.start.line] + range.start.character, lineStarts[range.end.line] + range.end.character) : source, fileName: `/fixture/game-${game}/assets.xml`,
      offsetAt: (position: Position) => lineStarts[position.line] + position.character, positionAt };
    return { doc, position: positionAt(cursor < 0 ? source.length : cursor) };
  }
  return {
    symbols, get symbolResolutions() { return symbolResolutions; },
    async complete(source: string, token?: { isCancellationRequested: boolean }) { const { doc, position } = document(source); return completion.provideAssetCompletionItems(doc, position, token); },
    validate(source: string) { const { doc } = document(source); return validation.collectAssetProblems(doc, registry ?? undefined); },
    async hover(source: string) { const { doc, position } = document(source); return completion.provideAssetHover(doc, position); },
    async cancelled(source: string) { const { doc, position } = document(source); return completion.provideAssetCompletionItems(doc, position, { isCancellationRequested: true }); },
    range(source: string, start: number, end: number) { const { doc, position } = document(source); return completion.completionRange(doc, position, start, end); }
  };
}
function asset(body: string) { return `<ModOps><Asset><Template>Factory</Template><Values>${body}</Values></Asset></ModOps>`; }
function labels(items: any[]) { return Array.from(items, item => typeof item.label === 'string' ? item.label : item.label.label); }

suite('template-aware asset completion and validation', () => {
  test('validates and completes the additional catalog fields while retaining obsolete-flag errors', async () => {
    const base = { ...metadata, properties: new Map(metadata.properties) };
    base.properties.set('Building', { name: 'Building', fields: [] });
    base.properties.set('ConstructionCategory', { name: 'ConstructionCategory', fields: [
      definition('BuildingList', 'Vector', { children: [definition('Building', 'Asset')] })
    ] });
    const h = harness(7, withModFields(base, 7, ['jakob_terraced_houses', 'neighbors-jakob']));
    const errors = (body: string) => h.validate(asset(body)).filter((p: any) => !p.warning);
    assert.strictEqual(errors('<Standard><InfluenceFarmersUp/><NeighborLevel>Engineer</NeighborLevel><AdjustToNeighbors>Farmer</AdjustToNeighbors></Standard>').length, 0);
    assert.ok(labels(await h.complete(asset('<Standard><|</Standard>'))).includes('InfluenceFarmersUp'));
    assert.ok(labels(await h.complete(asset('<Standard><|</Standard>'))).includes('NeighborLevel'));
    const menu = (body: string) => `<ModOps><ModOp Type="add" GUID="25000192" Path="/Values/ConstructionCategory/BuildingList"><Item>${body}</Item></ModOp></ModOps>`;
    assert.strictEqual(h.validate(menu('<CompactResidence/><City/><Secondary/><CompactBuilding>1</CompactBuilding>')).length, 0);
    assert.ok(labels(await h.complete(menu('<|'))).includes('CompactResidence'));
    assert.ok(h.validate(menu('<CompactBuilding>bad</CompactBuilding>')).some((p: any) => p.code === 'asset-invalid-value'));
    assert.ok(h.validate(menu('<CompactResidenc/>')).some((p: any) => p.code === 'asset-unknown-field'));
    assert.strictEqual(errors('<FarmersUp><InfluencedByNeighbors><Item><Building>1</Building></Item></InfluencedByNeighbors></FarmersUp>').length, 0);
    assert.ok(labels(await h.complete(asset('<|'))).includes('FarmersUp'));
    assert.ok(errors('<Building><AllowChangeDirection>1</AllowChangeDirection></Building>').some((p: any) => p.code === 'asset-unknown-field'));
    assert.ok(!labels(await h.complete(asset('<Building><|</Building>'))).includes('AllowChangeDirection'));
  });

  for (const game of [7, 8]) {
    test(`validates payloads rather than loader instructions and substitutions in game ${game}`, () => {
      const h = harness(game);
      const patch = (body: string) => `<ModOps><ModOp Type="merge" GUID="2" Path="/Values/Factory/Amount" Content="~/Values/Standard/GUID/text()">${body}</ModOp></ModOps>`;
      assert.strictEqual(h.validate(patch('<Amount>2</Amount>')).length, 0);
      assert.strictEqual(h.validate(patch('<Amount><ModOpContent/></Amount>')).length, 0);
      assert.ok(h.validate(patch('<Amount>bad</Amount>')).some((p: any) => p.code === 'asset-invalid-value'));
      assert.ok(h.validate(patch('<Amount><ModOpContent/><Bogus/></Amount>')).some((p: any) => p.code === 'asset-scalar-children'));
      assert.ok(h.validate(patch('<Amount><ModOpConten/></Amount>')).some((p: any) => p.code === 'asset-scalar-children'));
      assert.strictEqual(h.validate(asset('<Factory><Inputs><Item><ModOpContent/><Amount>2</Amount></Item></Inputs></Factory>')).length, 0);
      assert.ok(h.validate(asset('<Factory><Inputs><Item><ModOpContent/><Amount>bad</Amount></Item></Inputs></Factory>'))
        .some((p: any) => p.code === 'asset-invalid-value'));
      assert.strictEqual(h.validate('<ModOps><Asset><BaseAssetGUID><ModOpContent/></BaseAssetGUID></Asset></ModOps>').length, 0);
    });

    test(`follows native legacy merge wrappers without accepting nested duplicates in game ${game}`, async () => {
      const h = harness(game);
      for (const path of ['/Values/Factory', '//Factory']) {
        const patch = (body: string, operation = 'merge') => `<ModOps><ModOp Type="${operation}" GUID="2" Path="${path}">${body}</ModOp></ModOps>`;
        assert.strictEqual(h.validate(patch('<Factory><Enabled>1</Enabled></Factory>')).length, 0);
        assert.ok(h.validate(patch('<Factory><Enabled>yes</Enabled></Factory>')).some((p: any) => p.code === 'asset-invalid-value'));
        assert.ok(h.validate(patch('<Factory><Typo/></Factory>')).some((p: any) => p.code === 'asset-unknown-field'));
        assert.ok(labels(await h.complete(patch('<Factory><|</Factory>'))).includes('Enabled'));
        assert.ok(h.validate(patch('<Factory/>', 'add')).some((p: any) => p.code === 'asset-unknown-field'));
        assert.ok(h.validate(patch('<Factory/><Enabled>1</Enabled>')).some((p: any) => p.code === 'asset-unknown-field'));
      }
    });

    test(`validates scalar Asset references separately from asset objects in game ${game}`, async () => {
      const base = { ...metadata, properties: new Map(metadata.properties) };
      base.properties.set('Factory', { name: 'Factory', fields: [...metadata.properties.get('Factory')!.fields,
        definition('Targets', 'Vector', { children: [definition('Asset', 'Asset')] })] });
      const h = harness(game, base);
      const reference = (body: string) => asset(`<Factory><Targets><Item>${body}</Item></Targets></Factory>`);
      assert.strictEqual(h.validate(reference('<Asset>1</Asset>')).length, 0);
      assert.ok(h.validate(reference('<Asset>invalid</Asset>')).some((p: any) => p.code === 'asset-invalid-value'));
      assert.ok(h.validate(reference('<Asset><Bogus/></Asset>')).some((p: any) => p.code === 'asset-scalar-children'));
      assert.ok(labels(await h.complete(reference('<Asset>|</Asset>'))).includes('Bread'));
      assert.ok((await h.hover(reference('<Ass|et>1</Asset>'))).contents.value.includes('Asset'));
      assert.ok(h.validate('<ModOps><Asset>invalid object text</Asset></ModOps>').some((p: any) => p.code === 'asset-container-text'));
    });
  }

  test('accepts and suggests InstantResidences as a documented custom property', async () => {
    const h = harness(7, withModFields(metadata, 7, ['jakob_diagonal_residences']));
    assert.strictEqual(h.validate(asset('<InstantResidences/>')).length, 0);
    assert.strictEqual(h.validate('<ModOps><ModOp Type="merge" GUID="1500011565" Path="/Values"><InstantResidences/></ModOp></ModOps>').length, 0);
    const suggestion = (await h.complete(asset('<|'))).find((item: any) => item.label === 'InstantResidences');
    assert.ok(suggestion);
    assert.ok(suggestion.documentation.value.includes('Cheats Marker'));
    assert.ok((await h.hover(asset('<InstantResi|dences/>'))).contents.value.includes('Cheats Marker'));
    assert.ok(h.validate(asset('<InstantResidence/>')).some((problem: any) => problem.code === 'asset-unknown-property'));
    assert.ok(h.validate(asset('<Factory><InstantResidences/></Factory>')).some((problem: any) => problem.code === 'asset-unknown-field'));
    assert.ok(h.validate(asset('<InstantResidences>yes</InstantResidences>')).some((problem: any) => problem.code === 'asset-container-text'));
    assert.ok(h.validate(asset('<InstantResidences><Typo/></InstantResidences>')).some((problem: any) => problem.code === 'asset-unknown-field'));
    const unrelated = harness(7, metadata);
    assert.ok(unrelated.validate(asset('<InstantResidences/>')).some((problem: any) => problem.code === 'asset-unknown-property'));
    assert.ok(!labels(await unrelated.complete(asset('<|'))).includes('InstantResidences'));
  });

  test('validates, completes and documents shared alignment fields at their declared paths', async () => {
    const base: AssetMetadata = { ...metadata, properties: new Map(metadata.properties), templates: new Map(metadata.templates),
      datasets: new Map([...metadata.datasets, ['Region', ['Moderate', 'Colony01', 'Arctic', 'Africa']]]) };
    base.templates.set('ConstructionCategory', { name: 'ConstructionCategory', properties: ['ConstructionCategory'] });
    base.templates.set('PopulationLevel7', { name: 'PopulationLevel7', properties: ['PopulationLevel7'] });
    base.properties.set('ConstructionCategory', { name: 'ConstructionCategory', fields: [
      definition('BuildingList', 'Vector', { children: [definition('Building', 'Asset')] })
    ] });
    base.properties.set('PopulationLevel7', { name: 'PopulationLevel7', fields: [
      definition('PopulationInputs', 'Vector', { children: [
        definition('RequiredBuildings', 'Vector', { children: [definition('RequiredBuilding', 'Asset')] })
      ] })
    ] });
    const h = harness(7, withModFields(base, 7, ['shared-pools-and-definitions']));
    const menu = (body: string) => `<ModOps><ModOp Type="addPrevSibling" GUID="25000192" Path="/Values/ConstructionCategory/BuildingList/Item[Engineer&lt;=1][1]"><Item>${body}</Item></ModOp></ModOps>`;
    const populations = ['Farmer', 'Worker', 'Artisan', 'Engineer', 'Investor', 'Tourist', 'Scholar',
      'Jornalero', 'Obrero', 'Artista', 'Shepherd', 'Elder', 'Explorer', 'Technician'];
    assert.strictEqual(h.validate(menu(populations.map(name => `<${name}>0</${name}>`).join('') + '<Street/><Residence/>')).length, 0);
    const items = await h.complete(menu('<|'));
    for (const name of [...populations, 'Street', 'Residence']) { assert.ok(labels(items).includes(name), name); }
    assert.ok(items.find((item: any) => item.label === 'Engineer').documentation.value.includes('shared-pools-and-definitions'));
    const hover = await h.hover(menu('<Engi|neer>1</Engineer>'));
    assert.ok(hover.contents.value.includes('population threshold'));
    assert.ok(h.validate(menu('<Enginer>1</Enginer>')).some((problem: any) => problem.code === 'asset-unknown-field'));
    assert.ok(h.validate(menu('<Engineer>many</Engineer>')).some((problem: any) => problem.code === 'asset-invalid-value'));
    const hotel = (body: string) => `<ModOps><ModOp Type="add" GUID="601379" Path="/Values/PopulationLevel7/PopulationInputs/Item/RequiredBuildings"><Item>${body}</Item></ModOp></ModOps>`;
    assert.strictEqual(h.validate(hotel('<RequiredBuilding>601445</RequiredBuilding><Region>Moderate</Region>')).length, 0);
    assert.ok(labels(await h.complete(hotel('<|'))).includes('Region'));
    assert.deepStrictEqual(labels(await h.complete(hotel('<Region>|</Region>'))), ['Moderate', 'Colony01', 'Arctic', 'Africa']);
    assert.ok(h.validate(hotel('<Region>Typo</Region>')).some((problem: any) => problem.code === 'asset-invalid-value'));
    assert.ok(h.validate(menu('<Region>Moderate</Region>')).some((problem: any) => problem.code === 'asset-unknown-field'));
  });

  for (const game of [7, 8]) {
    test(`completes template properties and partial field names in game ${game}`, async () => {
      const h = harness(game);
      assert.deepStrictEqual(labels(await h.complete(asset('|'))).sort(), ['Factory', 'Standard']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><En|</Factory>'))).sort(), ['Amount', 'ByMode', 'Enabled', 'Input', 'Inputs', 'Mode', 'Modes', 'Nested']);
      const enabled = (await h.complete(asset('<Factory><En|</Factory>'))).find((item: any) => item.label === 'Enabled');
      assert.strictEqual(enabled.insertText.value, 'Enabled>$0</Enabled>');
    });
    test(`completes scalar choices, flags and compatible GUIDs in game ${game}`, async () => {
      const h = harness(game);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Enabled>|</Enabled></Factory>'))), ['0', '1']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Mode>|</Mode></Factory>'))), ['Fast', 'Slow']);
      const flags = await h.complete(asset('<Factory><Modes>Fast;S|</Modes></Factory>'));
      assert.deepStrictEqual(labels(flags), ['Slow']);
      assert.strictEqual(flags[0].range.start.character, asset('<Factory><Modes>Fast;').length - '</Values></Asset></ModOps>'.length);
      const references = await h.complete(asset('<Factory><Input>|</Input></Factory>'));
      assert.deepStrictEqual(labels(references), ['Bread', 'Search all assets…']);
      assert.ok(references[1].command, 'unrelated assets remain reachable through explicit search');
    });
    test(`completes vector and array structure in game ${game}`, async () => {
      const h = harness(game);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Inputs>|</Inputs></Factory>'))), ['Item']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Inputs><Item>|</Item></Inputs></Factory>'))), ['VectorElement', 'Amount']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><ByMode>|</ByMode></Factory>'))), ['Fast', 'Slow']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><ByMode><Fast>|</Fast></ByMode></Factory>'))), ['Amount']);
    });
    test(`resolves patch insertion and replacement context in game ${game}`, async () => {
      const h = harness(game);
      const patch = (operation: string, path: string, content: string) => `<ModOps><ModOp GUID="2" ${game === 8 ? `${operation}="${path}"` : `Type="${operation.toLowerCase()}" Path="Values${path}"`}>${content}</ModOp></ModOps>`;
      assert.deepStrictEqual(labels(await h.complete(patch('Merge', '/Factory', '<Enabled>|</Enabled>'))), ['0', '1']);
      assert.ok(labels(await h.complete(patch('Replace', '/Factory/Enabled', '<|'))).includes('Enabled'));
      assert.deepStrictEqual(labels(await h.complete(patch('Append', '/Factory/Inputs/Item', '|'))), ['Item']);
      assert.strictEqual(h.validate(patch('Merge', '/Factory', '<Typo/>')).filter((p: any) => p.code === 'asset-unknown-field').length, 1);
    });
    test(`handles nested auto-created assets and option substitution in game ${game}`, async () => {
      const h = harness(game);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Nested>|</Nested></Factory>'))), ['Template', 'IsBaseAutoCreateAsset', 'Values']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Nested><Template>|</Template></Nested></Factory>'))), ['Product']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Nested><Template>Product</Template><Values>|</Values></Nested></Factory>'))), ['Standard', 'Product']);
      assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Nested><Template>Product</Template><Values><Product>|</Product></Values></Nested></Factory>'))), ['Price']);
      assert.strictEqual(h.validate(asset('<Factory><Amount><ModValue Insert="$range"/></Amount></Factory>')).length, 0);
      assert.strictEqual(h.validate(asset('<Factory><Inputs><Item><VectorElement><InheritedIndex>0</InheritedIndex></VectorElement><Amount>1</Amount></Item><Item><Amount>2</Amount></Item></Inputs></Factory>')).length, 0);
      assert.strictEqual(h.validate(asset('<Factory><Amount>1</Amount><Amount>2</Amount></Factory>')).filter((p: any) => p.code === 'asset-duplicate-field').length, 1);
    });
    test(`warns for extra properties and errors for bad fields or values in game ${game}`, () => {
      const h = harness(game);
      const problems = h.validate(asset('<Product><Price>5</Price></Product><Factory><Enabled>yes</Enabled><Amount>101</Amount><Typo/></Factory>'));
      assert.strictEqual(problems.filter((p: any) => p.code === 'asset-extra-property' && p.warning).length, 1);
      assert.strictEqual(problems.filter((p: any) => p.code === 'asset-invalid-value').length, 2);
      assert.strictEqual(problems.filter((p: any) => p.code === 'asset-unknown-field').length, 1);
      assert.strictEqual(h.validate(asset('<Factory/>')).length, 0, 'missing fields inherit defaults');
      assert.strictEqual(h.validate(asset('<Factory><Input>2</Input></Factory>')).length, 0, 'pool and indirect reference compatibility is not a definite error');
      assert.strictEqual(h.validate(asset('<Factory><Input>1</Input></Factory>')).length, 0);
    });
  }
  test('retains known custom templates as labelled nominal fallback for auto-created assets', async () => {
    const registry = { ...metadata, templates: new Map(metadata.templates) };
    registry.templates.set('CustomProduct', { name: 'CustomProduct', properties: ['Standard', 'Product'], modded: true });
    const h = harness(7, registry);
    const items = await h.complete(asset('<Factory><Nested><Template>|</Template></Nested></Factory>'));
    assert.deepStrictEqual(labels(items), ['Product', 'CustomProduct']);
    assert.ok(items.find((item: any) => item.label === 'CustomProduct').detail.includes('Mod-template'));
  });

  test('inline template completion and validation exclude unrelated mod templates', async () => {
    const registry = { ...metadata, templates: new Map(metadata.templates) };
    registry.templates.set('CustomProduct', { name: 'CustomProduct', properties: ['Standard', 'Product'], modded: true });
    registry.templates.set('UnrelatedFactory', { name: 'UnrelatedFactory', properties: ['Standard', 'Factory'], modded: true });
    registry.templates.set('OnlyStandard', { name: 'OnlyStandard', properties: ['Standard'], modded: true });
    const h = harness(7, registry);
    const items = await h.complete(asset('<Factory><Nested><Template>|</Template></Nested></Factory>'));
    assert.deepStrictEqual(labels(items), ['Product', 'CustomProduct']);
    for (const name of ['UnrelatedFactory', 'OnlyStandard']) {
      assert.ok(h.validate(asset(`<Factory><Nested><Template>${name}</Template></Nested></Factory>`))
        .some((problem: any) => problem.code === 'asset-invalid-value'), name);
    }
    assert.strictEqual(h.validate(asset('<Factory><Nested><Template>CustomProduct</Template></Nested></Factory>')).length, 0);
  });

  test('inline template restrictions preserve required and allowed properties', async () => {
    const registry = { ...metadata, templates: new Map(metadata.templates), properties: new Map(metadata.properties) };
    registry.templates.set('CustomProduct', { name: 'CustomProduct', properties: ['Standard', 'Product'], modded: true });
    registry.templates.set('UnrelatedFactory', { name: 'UnrelatedFactory', properties: ['Standard', 'Factory'], modded: true });
    const factory = metadata.properties.get('Factory')!;
    registry.properties.set('Factory', { ...factory, fields: factory.fields.map(field => field.name === 'Nested'
      ? { ...field, neededProperty: 'Product', allowedTemplates: undefined, allowedProperties: ['Product'] } : field) });
    const h = harness(7, registry);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Nested><Template>|</Template></Nested></Factory>'))), ['Product', 'CustomProduct']);
    assert.ok(h.validate(asset('<Factory><Nested><Template>UnrelatedFactory</Template></Nested></Factory>'))
      .some((problem: any) => problem.code === 'asset-invalid-value'));
    const generated = childFields(registry, registry.properties.get('Factory')!.fields.find(field => field.name === 'Nested')!)[0];
    assert.strictEqual(generated.neededProperty, 'Product');
    assert.strictEqual(valueProblem(registry, { ...generated, allowedTemplates: ['UnrelatedFactory'] }, 'UnrelatedFactory'), 'Template UnrelatedFactory is not allowed here.');
  });

  test('cold GUID and base-asset selectors recompute their template context after loading', async () => {
    for (const source of ['<ModOps><ModOp GUID="2" Add="/"><|</ModOp></ModOps>',
      '<ModOps><Asset><BaseAssetGUID>2</BaseAssetGUID><Values><|</Values></Asset></ModOps>']) {
      const h = harness(7, metadata, true);
      assert.deepStrictEqual(labels(await h.complete(source)), ['Standard', 'Factory']);
    }
  });

  test('completion and hover discard results after a source change during asynchronous loading', async () => {
    let release!: () => void, gamePath = '/old-game';
    const wait = new Promise<void>(resolve => { release = resolve; });
    const h = harness(7, metadata, true, { load: () => wait, source: () => gamePath });
    const source = asset('<Factory><Input>|</Input></Factory>');
    const pending = h.complete(source), hover = h.hover(source);
    gamePath = '/new-game'; release();
    assert.strictEqual((await pending).length, 0);
    assert.strictEqual(await hover, undefined);
  });

  test('completion discards a cancelled asynchronous load', async () => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const h = harness(7, metadata, true, { load: () => wait });
    const token = { isCancellationRequested: false };
    const pending = h.complete(asset('<Factory><Input>|</Input></Factory>'), token);
    token.isCancellationRequested = true; release();
    assert.strictEqual((await pending).length, 0);
  });

  test('resolves inherited reference templates from one snapshot and shares field documentation', async () => {
    const h = harness();
    h.symbols.set('3', { guid: '3', name: 'InheritedBread', baseAsset: '1' } as any);
    const references = await h.complete(asset('<Factory><Input>|</Input></Factory>'));
    assert.deepStrictEqual(labels(references), ['Bread', 'InheritedBread', 'Search all assets…']);
    assert.strictEqual(references[0].documentation, references[1].documentation);
    assert.ok(!labels(references).includes('Bakery'), 'known unrelated vanilla assets are excluded');
    assert.strictEqual(h.symbolResolutions, 0, 'do not re-query the source for each completion candidate');
  });
  test('uses explicit custom properties while excluding pools and unknown templates without evidence', async () => {
    const registry = { ...metadata, templates: new Map(metadata.templates) };
    registry.templates.set('AssetPool', { name: 'AssetPool', properties: ['Standard', 'AssetPool'] });
    const h = harness(7, registry);
    h.symbols.set('3', { guid: '3', name: 'CustomGoods', template: 'ModdedProduct', modName: 'CustomMod', properties: ['Product'] } as any);
    h.symbols.set('4', { guid: '4', name: 'GoodsPool', template: 'AssetPool', poolTargets: ['1'] } as any);
    h.symbols.set('5', { guid: '5', name: 'UnknownGoods', template: 'UnknownProduct', modName: 'CustomMod' } as any);
    const items = await h.complete(asset('<Factory><Input>|</Input></Factory>'));
    assert.ok(labels(items).includes('Bread'));
    assert.ok(!labels(items).includes('GoodsPool'));
    assert.ok(labels(items).includes('CustomGoods'));
    assert.ok(!labels(items).includes('Bakery'));
    assert.ok(!labels(items).includes('UnknownGoods'));
    assert.strictEqual(items.find((item: any) => item.insertText === '3').detail, undefined, 'explicit matching properties are confirmed');
    assert.ok(items.find((item: any) => item.label === 'Search all assets…').command);
  });
  test('retains an explicitly typed GUID even when its asset is outside the field suggestions', async () => {
    const items = await harness().complete(asset('<Factory><Input>2|</Input></Factory>'));
    const exact = items.find((item: any) => item.insertText === '2');
    assert.ok(exact);
    assert.ok(exact.detail.includes('Exact GUID'));
  });
  test('incomplete template evaluation keeps evidence-backed GUIDs without exposing unrelated assets', async () => {
    const h = harness(7, { ...metadata, templatesUncertain: true });
    h.symbols.set('3', { guid: '3', name: 'CustomGoods', template: 'MissingCustom', properties: ['Product'], modName: 'my-mod' } as any);
    h.symbols.set('4', { guid: '4', name: 'UnknownGoods', template: 'MissingOther', modName: 'my-mod' } as any);
    const items = await h.complete(asset('<Factory><Input>|</Input></Factory>'));
    assert.deepStrictEqual(labels(items), ['CustomGoods', 'Bread', 'Search all assets…']);
    assert.ok(items.find((item: any) => item.insertText === '1').detail, 'stale template membership has an explanation');
    assert.ok(!labels(items).includes('Bakery') && !labels(items).includes('UnknownGoods'));
    const exact = await h.complete(asset('<Factory><Input>2|</Input></Factory>'));
    assert.ok(exact.find((item: any) => item.insertText === '2').detail.includes('Exact GUID'));
  });
  test('scalar ModOps do not broaden completion or downgrade matching assets', async () => {
    const h = harness();
    const affected = parseAssetPatchTargets('<ModOps><ModOp GUID="2" Type="merge" Path="/Values/Factory"><Amount>3</Amount></ModOp><ModOp GUID="1" Type="replace" Path="/Values/Standard/Name"><Name>RenamedBread</Name></ModOp></ModOps>');
    for (const guid of affected) { const symbol = h.symbols.get(guid); if (symbol) { h.symbols.set(guid, { ...symbol, capabilitiesUncertain: true } as any); } }
    assert.deepStrictEqual(affected, [], 'only capability-changing patches should mark symbols uncertain');
    const items = await h.complete(asset('<Factory><Input>|</Input></Factory>'));
    assert.deepStrictEqual(labels(items), ['Bread', 'Search all assets…']);
    assert.strictEqual(items[0].detail, undefined, 'a scalar edit does not downgrade a known property match');
  });
  test('offers inferred property names when a mod-template snapshot is unresolved', async () => {
    const h = harness(8, { ...metadata, templatesUncertain: true });
    const items = await h.complete('<ModOps><Asset><Template>FreshCustom</Template><Values>|</Values></Asset></ModOps>');
    assert.deepStrictEqual(labels(items), ['Standard', 'Factory', 'Product']);
    assert.ok(items.every((item: any) => item.detail.includes('inferred')));
  });
  test('keeps plain scalar content empty and puts its type/default/bounds in hover', async () => {
    const h = harness();
    for (const body of ['<Standard><Name>|</Name></Standard>', '<Standard><Name>existing|</Name></Standard>',
      '<Factory><Amount>|</Amount></Factory>', '<Factory><Amount>2|</Amount></Factory>']) {
      assert.deepStrictEqual(labels(await h.complete(asset(body))), []);
    }
    const hover = await h.hover(asset('<Factory><Amount>|</Amount></Factory>'));
    assert.ok(hover.contents.value.includes('Type: `Integer`'));
    assert.ok(hover.contents.value.includes('Default: `10`'));
    assert.ok(hover.contents.value.includes('Minimum: 0'));
    assert.ok(hover.contents.value.includes('Maximum: 100'));
    const value = await h.hover(asset('<Factory><Amount>2|</Amount></Factory>'));
    assert.strictEqual(value.range.end.character, asset('<Factory><Amount>2').length - '</Values></Asset></ModOps>'.length);
    assert.ok(value.range.start.character <= value.range.end.character);
    const name = await h.hover(asset('<Standard><Na|me>example</Name></Standard>'));
    assert.ok(name.contents.value.includes('Type: `String`'));
  });
  test('offers neither child tags nor content completions inside leaf scalars or comments', async () => {
    const h = harness();
    assert.deepStrictEqual(labels(await h.complete(asset('<Standard><Name><|</Name></Standard>'))), []);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Amount><|</Amount></Factory>'))), []);
    assert.deepStrictEqual(labels(await h.complete(asset('<!-- <Factory><Amount>| -->'))), []);
    assert.strictEqual(await h.hover(asset('<!-- <Factory><Amount>| -->')), undefined);
  });
  test('missing metadata and cancelled requests cannot produce fallback content', async () => {
    const h = harness(7, null);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Amount>|</Amount></Factory>'))), []);
    assert.strictEqual(await h.hover(asset('<Factory><Amount>|</Amount></Factory>')), undefined);
    assert.deepStrictEqual(labels(await harness().cancelled(asset('<Factory><Input>|</Input></Factory>'))), []);
  });
  test('disables word suggestions only through the Anno language default', () => {
    const manifest = require('../../../package.json');
    const defaults = manifest.contributes.configurationDefaults;
    assert.strictEqual(defaults['[anno-xml]']['editor.wordBasedSuggestions'], 'off');
    assert.strictEqual(defaults['[xml]']['editor.wordBasedSuggestions'], undefined);
    assert.strictEqual(defaults['editor.wordBasedSuggestions'], undefined);
  });
  test('renames existing XML tags without duplicating brackets or closing tags', async () => {
    const h = harness();
    const items = await h.complete(asset('<Factory><En|abled /></Factory>'));
    assert.strictEqual(items.find((item: any) => item.label === 'Enabled').insertText, 'Enabled');
  });
  test('keeps unsupported structured types open instead of reporting guessed errors', () => {
    const unknown = definition('Variable', 'Variable');
    assert.strictEqual(valueProblem(metadata, unknown, 'value'), undefined);
  });
  test('suggests observed default children while keeping incomplete structures open', async () => {
    const properties = new Map(metadata.properties);
    properties.set('Factory', { name: 'Factory', fields: [
      definition('Amount', 'Integer'), definition('Dynamic', 'Variable', {
        childrenComplete: false, children: [definition('Value', 'Unknown'), definition('IsVariable', 'Unknown')]
      })
    ] });
    const h = harness(7, { ...metadata, properties });
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Dynamic>|</Dynamic></Factory>'))), ['Value', 'IsVariable']);
    assert.strictEqual(h.validate(asset('<Factory><Dynamic><OtherValidChild>1</OtherValidChild></Dynamic></Factory>')).length, 0);
    assert.strictEqual(h.validate(asset('<Factory><Dynamic><Value>some-variable</Value></Dynamic><Amount>wrong</Amount></Factory>')).filter((p: any) => p.code === 'asset-invalid-value').length, 1);
  });
  test('does not turn ambiguous patch target paths into definite field errors', () => {
    const h = harness(8);
    const problems = h.validate('<ModOps><ModOp GUID="2" Merge="/Factory/*"><Mode>Unknown</Mode><Typo/></ModOp></ModOps>');
    assert.strictEqual(problems.length, 0);
  });
  test('offers base asset GUIDs and template/property attribute values', async () => {
    const h = harness(8);
    assert.deepStrictEqual(labels(await h.complete('<ModOps><Asset><BaseAssetGUID>|</BaseAssetGUID><Values/></Asset></ModOps>')), ['Bread', 'Bakery']);
    assert.deepStrictEqual(labels(await h.complete('<ModOps><ModOp Template="|" Merge="/"/></ModOps>')), ['Factory', 'Product']);
    assert.deepStrictEqual(labels(await h.complete('<ModOps><ModOp Property="|" Merge="/"/></ModOps>')), ['Standard', 'Factory', 'Product']);
  });
  test('completes verified special serialization structures without default values', async () => {
    const properties = new Map(metadata.properties);
    properties.set('Factory', { name: 'Factory', fields: [definition('Upgrade', 'Upgrade'), definition('Fraction', 'FloatOrPercental'),
      definition('Participant', 'Variable', { variableType: 'Asset', neededProperty: 'Product' }),
      definition('ColorWithDefault', 'Color', { children: [definition('None', 'Unknown')] }), definition('ColorWithoutDefault', 'Color'),
      definition('Grid', 'Matrix', { dataSet: 'Mode', innerDataSet: 'Mode' }), definition('Delay', 'Time', { defaultValue: '5000' })] });
    const h = harness(8, { ...metadata, properties });
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Upgrade>|</Upgrade></Factory>'))), ['Value', 'Percental']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Fraction>|</Fraction></Factory>'))), ['Value', 'Percental']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Participant>|</Participant></Factory>'))), ['Value', 'IsVariable']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Participant><Value>|</Value><IsVariable>0</IsVariable></Participant></Factory>'))), ['Bread', 'Search all assets…']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Participant><Value>|</Value><IsVariable>1</IsVariable></Participant></Factory>'))), []);
    assert.ok(labels(await h.complete(asset('<Factory><ColorWithoutDefault>|</ColorWithoutDefault></Factory>'))).includes('HighContrast'));
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Grid>|</Grid></Factory>'))), ['Fast', 'Slow']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Grid><Fast>|</Fast></Grid></Factory>'))), ['Fast', 'Slow']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Delay>|</Delay></Factory>'))), []);
    assert.strictEqual(h.validate(asset('<Factory><Participant><Value>ActiveEmperor</Value><IsVariable>1</IsVariable></Participant><Upgrade><ExtraEngineField>1</ExtraEngineField></Upgrade></Factory>')).length, 0);
    assert.strictEqual(h.validate('<ModOps><Asset><Template>Factory</Template><Bogus/></Asset></ModOps>').filter((p: any) => p.code === 'asset-unknown-header').length, 1);
  });
  for (const eol of ['\n', '\r\n']) {
    test(`keeps multiline value completion ranges on the cursor line for ${JSON.stringify(eol)}`, async () => {
      const h = harness();
      const mode = asset(`<Factory><Mode>${eol}  |${eol}</Mode></Factory>`);
      const choices = await h.complete(mode);
      assert.deepStrictEqual(labels(choices), ['Fast', 'Slow']);
      for (const item of choices) {
        assert.strictEqual(item.range.start.line, 1);
        assert.strictEqual(item.range.end.line, 1);
        assert.strictEqual(item.range.start.character, 2);
        assert.strictEqual(item.range.end.character, 2);
      }
      const partial = await h.complete(asset(`<Factory><Mode>${eol}  F|ast  ${eol}</Mode></Factory>`));
      assert.strictEqual(partial[0].range.start.character, 2);
      assert.strictEqual(partial[0].range.end.character, 6);
      const flags = await h.complete(asset(`<Factory><Modes>${eol}  Fast;${eol}    S|low  ${eol}</Modes></Factory>`));
      assert.deepStrictEqual(labels(flags), ['Slow']);
      assert.strictEqual(flags[0].range.start.line, 2);
      assert.strictEqual(flags[0].range.end.line, 2);
      assert.strictEqual(flags[0].range.start.character, 4);
      assert.strictEqual(flags[0].range.end.character, 8);
      const templates = await h.complete(`<ModOps><Asset><Template>${eol}  |${eol}</Template><Values/></Asset></ModOps>`);
      assert.deepStrictEqual(labels(templates), ['Factory', 'Product']);
      assert.strictEqual(templates[0].range.start.line, 1);
      assert.strictEqual(templates[0].range.end.line, 1);
      const guid = await h.complete(asset(`<Factory><Input>${eol}  |${eol}</Input></Factory>`));
      assert.strictEqual(guid[0].range.start.line, 1);
      assert.strictEqual(guid[0].range.end.line, 1);
    });
  }
  test('clamps exported completion ranges around the cursor and preserves indentation', () => {
    const h = harness();
    const range = h.range('first\n    |second  \nlast', 0, 10000);
    assert.strictEqual(range.start.line, 1);
    assert.strictEqual(range.end.line, 1);
    assert.strictEqual(range.start.character, 4);
    assert.strictEqual(range.end.character, 10);
  });
  test('container navigation preserves serialized wrappers', () => {
    const inputs = metadata.properties.get('Factory')!.fields.find(field => field.name === 'Inputs')!;
    assert.strictEqual(childFields(metadata, inputs)[0].name, 'Item');
    assert.strictEqual(fieldAtPath(metadata, 'Factory', ['Inputs', 'Item', 'Amount'])?.dataType, 'Integer');
    assert.strictEqual(fieldAtPath(metadata, 'Factory', ['ByMode', 'Fast', 'Amount'])?.dataType, 'Integer');
    assert.strictEqual(fieldAtPath(metadata, 'Factory', ['Inputs', 'Amount']), undefined);
  });
  test('does not guess rules for unsupported data types or reject empty defaults', () => {
    assert.strictEqual(valueProblem(metadata, definition('Script', 'ScriptId'), 'some/script'), undefined);
    assert.strictEqual(valueProblem(metadata, definition('Amount', 'Integer'), ''), undefined);
    assert.ok(valueProblem(metadata, definition('Amount', 'Integer'), '1.2'));
    assert.ok(valueProblem(metadata, definition('Big', 'UnsignedInt64'), '18446744073709551616'));
    assert.strictEqual(valueProblem(metadata, definition('Big', 'UnsignedInt64'), '18446744073709551615'), undefined);
  });
});
