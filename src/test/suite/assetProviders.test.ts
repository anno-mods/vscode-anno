/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadata';
import { childFields, fieldAtPath, valueProblem } from '../../languages/xml/assetRules';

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

function harness(game = 7, registry = metadata) {
  class Position { constructor(public line: number, public character: number) {} }
  class Range { constructor(public start: Position, public end: Position) {} }
  class CompletionItem { constructor(public label: any, public kind: any) {} }
  const symbols = new Map([
    ['1', { guid: '1', name: 'Bread', template: 'Product' }],
    ['2', { guid: '2', name: 'Bakery', template: 'Factory' }]
  ]);
  const SymbolRegistry = { all: (version: number) => { assert.strictEqual(version, game); return symbols; }, resolve: (guid: string, version: number) => {
    assert.strictEqual(version, game); return symbols.get(guid);
  } };
  const context = load('../../languages/xml/assetContext', {
    '../../editor/modContext': { getForDocument: () => ({ version: game }) }, '../../data/symbols': { SymbolRegistry }
  });
  const vscode = { Position, Range, CompletionItem, CompletionItemKind: { Value: 12, Property: 9 },
    MarkdownString: class { constructor(public value: string) {} }, SnippetString: class { constructor(public value: string) {} } };
  const overrides = { vscode, './assetContext': context, '../../editor': {}, '../../utils/logger': { warn() {} }, '../../anno': { GameVersion: { Auto: 0 } },
    '../../data/assetMetadata': { getAssetMetadata: async () => registry }, '../../data/symbols': { SymbolRegistry },
    '../../editor/modContext': { getForDocument: () => ({ version: game }) } };
  const completion = load('../../languages/xml/assetCompletion', overrides);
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
    const doc = { getText: () => source, fileName: `/fixture/game-${game}/assets.xml`,
      offsetAt: (position: Position) => lineStarts[position.line] + position.character, positionAt };
    return { doc, position: positionAt(cursor < 0 ? source.length : cursor) };
  }
  return {
    async complete(source: string) { const { doc, position } = document(source); return completion.provideAssetCompletionItems(doc, position); },
    validate(source: string) { const { doc } = document(source); return validation.collectAssetProblems(doc, registry); },
    range(source: string, start: number, end: number) { const { doc, position } = document(source); return completion.completionRange(doc, position, start, end); }
  };
}
function asset(body: string) { return `<ModOps><Asset><Template>Factory</Template><Values>${body}</Values></Asset></ModOps>`; }
function labels(items: any[]) { return Array.from(items, item => typeof item.label === 'string' ? item.label : item.label.label); }

suite('template-aware asset completion and validation', () => {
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
      assert.deepStrictEqual(labels(references), ['Bread', 'Bakery']);
      assert.ok(references[0].sortText < references[1].sortText);
      assert.ok(references[1].detail.includes('indirect'));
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
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Participant><Value>|</Value><IsVariable>0</IsVariable></Participant></Factory>'))), ['Bread', 'Bakery']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Participant><Value>|</Value><IsVariable>1</IsVariable></Participant></Factory>'))), ['String']);
    assert.ok(labels(await h.complete(asset('<Factory><ColorWithoutDefault>|</ColorWithoutDefault></Factory>'))).includes('HighContrast'));
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Grid>|</Grid></Factory>'))), ['Fast', 'Slow']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Grid><Fast>|</Fast></Grid></Factory>'))), ['Fast', 'Slow']);
    assert.deepStrictEqual(labels(await h.complete(asset('<Factory><Delay>|</Delay></Factory>'))), ['5000']);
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
