/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadata';

function load(relative: string, overrides: Record<string, unknown>): any {
  const filename = require.resolve(relative), localRequire = createRequire(filename), exports = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
    require: (name: string) => name in overrides ? overrides[name] : localRequire(name) }, { filename });
  return exports;
}
function field(name: string, dataType: string, extra: Partial<FieldDefinition> = {}): FieldDefinition {
  return { name, dataType, children: [], ...extra };
}
const metadata: AssetMetadata = {
  templates: new Map([['Factory', { name: 'Factory', properties: ['Factory'] }]]), datasets: new Map([['Mode', ['Fast', 'Slow']]]),
  properties: new Map([['Factory', { name: 'Factory', fields: [
    field('Items', 'Vector', { children: [field('Amount', 'Integer')] }),
    field('Details', 'Struct', { children: [field('Label', 'String')] }),
    field('Nested', 'AutoCreateAsset'), field('Label', 'String'),
    field('ScalarArray', 'Array', { dataSet: 'Mode' }), field('ScalarVector', 'Vector'),
    ...['Int', 'Float', 'Bool', 'Asset', 'UiText'].map(variableType => field(`Literal${variableType}`, 'Variable', { variableType })),
    field('UnknownShape', 'Unknown', { childrenComplete: false, children: [field('Example', 'Unknown')] })
  ] }]])
};
const contextModule = { getForDocument: () => ({ version: 8 }) };
const context = load('../../languages/xml/assetContext', {
  '../../editor/modContext': contextModule, '../../data/symbols': { SymbolRegistry: { resolve: () => undefined } }
});
const validation = load('../../languages/xml/assetValidation', {
  vscode: {}, './assetContext': context, '../../data/assetMetadata': {}, '../../editor': {}, '../../utils/logger': {},
  '../../editor/modContext': contextModule, '../../anno': { GameVersion: { Auto: 0 } }
});
function problems(body: string, registry: AssetMetadata | undefined = metadata) {
  const source = `<ModOps><Asset><Template>Factory</Template><Values>${body}</Values></Asset></ModOps>`;
  return validation.collectAssetProblems({ getText: () => source, fileName: '/mod/assets.xml' }, registry) as any[];
}

suite('template validation negative cases', () => {
  test('names unresolved dependencies instead of a generic template warning across the first line', () => {
    for (const eol of ['\n', '\r\n']) {
      const source = `<ModOps>${eol}</ModOps>`;
      const document = { getText: () => source, fileName: '/mod/assets.xml' };
      const result = validation.collectAssetProblems(document, { ...metadata, templatesUncertain: true,
        unresolvedDependencies: ['columnskins', 'other-mod'] });
      assert.deepStrictEqual(Array.from(result, (problem: any) => ({ ...problem })), [
        { start: 0, end: 8, code: 'asset-unresolved-dependency', warning: true, message: 'Unresolved `columnskins` dependency.' },
        { start: 0, end: 8, code: 'asset-unresolved-dependency', warning: true, message: 'Unresolved `other-mod` dependency.' }
      ]);
    }
  });

  test('anchors template and metadata warnings on ModOps after declarations, comments and blank lines', () => {
    for (const source of ['<ModOps/>', '<ModOps>\n</ModOps>', '<ModOps>\r\n</ModOps>',
      '\n\n<ModOps>\n</ModOps>', '<?xml version="1.0"?>\n<!-- <ModOps/> -->\n<ModOps\n>\n</ModOps>']) {
      const document = { getText: () => source, fileName: '/mod/assets.xml' };
      for (const registry of [undefined, { ...metadata, templatesUncertain: true }]) {
        const [problem] = validation.collectAssetProblems(document, registry);
        const start = source.lastIndexOf('<ModOps');
        assert.strictEqual(problem.start, start);
        assert.strictEqual(problem.end, source.indexOf('>', start) + 1);
        if (registry) { assert.strictEqual(problem.message, 'Could not evaluate mod templates. Check saved files, includes and tools.'); }
      }
    }
  });

  test('does not guess unknown-template errors when mod-template evaluation is unresolved', () => {
    const source = '<ModOps><Asset><Template>ModTemplate</Template><Values><Factory><Label>name</Label></Factory></Values></Asset></ModOps>';
    const document = { getText: () => source, fileName: '/mod/assets.xml' };
    const exact = validation.collectAssetProblems(document, metadata);
    assert.ok(exact.some((problem: any) => problem.code === 'asset-unknown-template'));
    const uncertain = validation.collectAssetProblems(document, { ...metadata, templatesUncertain: true });
    assert.ok(!uncertain.some((problem: any) => problem.code === 'asset-unknown-template'));
    assert.strictEqual(uncertain.filter((problem: any) => problem.code === 'asset-template-context-uncertain' && problem.warning).length, 1);
  });

  test('rejects text in properties and declared structural fields', () => {
    for (const body of ['<Factory>garbage</Factory>', '<Factory><Items>garbage</Items></Factory>',
      '<Factory><Details>garbage</Details></Factory>', '<Factory><Nested>garbage</Nested></Factory>',
      'garbage<Factory/>']) {
      assert.ok(problems(body).some(problem => problem.code === 'asset-container-text'), body);
    }
  });

  test('keeps scalar CDATA, whitespace, ModValue content and unknown inferred shapes legal', () => {
    for (const body of ['<Factory><Label><![CDATA[free < text]]></Label></Factory>',
      '<Factory> \n <Items> \n <Item><Amount>1</Amount></Item></Items></Factory>',
      '<Factory><Items><ModValue Option="items"/></Items></Factory>',
      '<Factory><ScalarArray><Fast>200</Fast></ScalarArray><ScalarVector><Item>42</Item></ScalarVector></Factory>',
      '<Factory><LiteralInt>42<Value>42</Value><IsVariable>0</IsVariable></LiteralInt></Factory>',
      '<Factory><UnknownShape>engine-defined content</UnknownShape></Factory>']) {
      assert.strictEqual(problems(body).length, 0, body);
    }
  });

  test('checks literal Variable values against their declared type', () => {
    for (const type of ['Int', 'Float', 'Bool', 'Asset', 'UiText']) {
      const body = `<Factory><Literal${type}><Value>not-a-literal</Value><IsVariable>0</IsVariable></Literal${type}></Factory>`;
      assert.ok(problems(body).some(problem => problem.code === 'asset-invalid-value'), type);
    }
    for (const [type, value] of [['Int', '42'], ['Float', '1.5'], ['Bool', '1'], ['Asset', '15'], ['UiText', '16']]) {
      assert.strictEqual(problems(`<Factory><Literal${type}><Value>${value}</Value><IsVariable>0</IsVariable></Literal${type}></Factory>`).length, 0);
    }
  });

  test('allows variable names and ModValue substitutions in conditional literals', () => {
    for (const type of ['Int', 'Float', 'Bool', 'Asset', 'UiText']) {
      assert.strictEqual(problems(`<Factory><Literal${type}><Value>named_variable</Value><IsVariable>1</IsVariable></Literal${type}></Factory>`).length, 0);
    }
    assert.strictEqual(problems('<Factory><LiteralInt><Value><ModValue Option="amount"/></Value><IsVariable>0</IsVariable></LiteralInt></Factory>').length, 0);
  });

  test('reports one unavailable warning while preserving syntax diagnostics', () => {
    const source = '<ModOps><Bad></ModOps>';
    const result = validation.collectAssetProblems({ getText: () => source }, undefined);
    assert.strictEqual(result.filter((problem: any) => problem.code === 'asset-metadata-unavailable').length, 1);
    assert.ok(result.some((problem: any) => problem.code === 'xml-syntax'));
    assert.ok(result.find((problem: any) => problem.code === 'asset-metadata-unavailable').warning);
    assert.ok(!result.some((problem: any) => problem.code === 'asset-invalid-value'));
  });
});
