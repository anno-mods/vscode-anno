/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';

function load(relative: string, overrides: Record<string, unknown>) {
  const filename = require.resolve(relative), localRequire = createRequire(filename), exports = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
    require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
  }, { filename });
  return exports as any;
}

function harness(version = 8) {
  let nodeInfo: any = {};
  let provider: any;
  let symbolRequests = 0;
  const symbols = new Map<string, { guid: string; name?: string; template?: string; baseAsset?: string }>([['1', { guid: '1', name: 'Bread', template: 'Product' }]]);
  const modContext = { getForDocument: () => ({ version }) };
  const SymbolRegistry = { ensureLoaded: async () => {}, all() { symbolRequests++; return symbols; }, resolveTemplate() { throw new Error('Selector completion must resolve against its single source snapshot.'); }, resolve: (guid: string) => symbols.get(guid) };
  const context = load('../../languages/xml/assetContext', {
    '../../editor/modContext': modContext, '../../data/symbols': { SymbolRegistry }
  });
  const vscode = {
    CompletionItem: class { constructor(public label: unknown, public kind: unknown) {} },
    SnippetString: class { constructor(public value: string) {} },
    CompletionItemKind: { Value: 1, Snippet: 2, Property: 3, Enum: 4 },
    languages: { registerCompletionItemProvider(_selector: unknown, registered: any) { provider = registered; return { dispose() {} }; } }
  };
  const completion = load('../../languages/xml/autoComplete', {
    vscode, './modops': { getTagInfos: () => ({}) }, '../../anno': { GameVersion: { Anno5: 5, Anno8: 8 } },
    '../../anno/xml': { getPatchType: () => 'assets' }, '../../editor': {},
    '../../editor/text': { getAutoCompletePath: () => nodeInfo }, '../../editor/modContext': modContext,
    '../../data/symbols': { SymbolRegistry }, './assetContext': context,
    './assetCompletion': { completionRange: () => ({}) },
    '../../features/guidCounter': { GuidCounter: { use() {}, getCompletionItems: () => [{ label: '<New GUID>', insertText: '100' }] } }
  });
  completion.activate();
  return {
    symbols,
    get symbolRequests() { return symbolRequests; },
    async complete(source: string, info: any) {
      nodeInfo = info;
      const offset = source.indexOf('|'); source = source.replace('|', '');
      const document = { getText: () => source, fileName: '/fixture/assets.xml', uri: { fsPath: '/fixture/assets.xml' },
        offsetAt: () => offset, positionAt: (character: number) => ({ line: 0, character }) };
      return provider.provideCompletionItems(document, { line: 0, character: offset }, { isCancellationRequested: false }, {});
    }
  };
}

suite('legacy completion stays structural or explicitly GUID-specific', () => {
  test('offers short ModOp snippets for Anno 2070', async () => {
    const h = harness(5);
    const items = await h.complete('<ModOps>\n  <|\n</ModOps>', { isModOpLevel: true, type: 'freshOpen' });
    assert.ok(items.some((item: any) => item.insertText?.value.startsWith('ModOp Replace=')));
    assert.ok(items.some((item: any) => item.insertText?.value.startsWith('ModOp Merge=')));
  });
  test('never falls back to all GUIDs after scalar opening tags without metadata', async () => {
    const h = harness();
    for (const field of ['Amount', 'Name', 'NewEngineScalar']) {
      const items = await h.complete(`<ModOps><Asset><Template>Factory</Template><Values><Factory><${field}>|</${field}></Factory></Values></Asset></ModOps>`,
        { path: `/Asset/Values/Factory/${field}`, tag: field, type: 'afterClose' });
      assert.strictEqual(items.length, 0);
    }
    assert.strictEqual(h.symbolRequests, 0);
  });
  test('does not offer GUIDs inside comments, even if legacy scanning finds a GUID-like token', async () => {
    const h = harness();
    const items = await h.complete('<ModOps><!-- <ModOp GUID="|"/> --></ModOps>',
      { path: '/ModOps', tag: 'ModOp', type: 'value', attribute: 'GUID' });
    assert.strictEqual(items.length, 0);
    assert.strictEqual(h.symbolRequests, 0);
  });
  test('keeps new GUID generation in Standard/GUID and actual GUID selector values', async () => {
    const h = harness();
    const own = await h.complete('<ModOps><Asset><Template>Factory</Template><Values><Standard><GUID>1|</GUID></Standard></Values></Asset></ModOps>',
      { path: '/Asset/Values/Standard/GUID', tag: 'GUID' });
    assert.strictEqual(own[0].label, '<New GUID>');
    const selector = await h.complete('<ModOps><ModOp GUID="|" Merge="/"/></ModOps>',
      { path: '/ModOps', tag: 'ModOp', type: 'value', attribute: 'GUID' });
    assert.strictEqual(selector.length, 1);
    assert.strictEqual(selector[0].insertText, '1');
    assert.strictEqual(h.symbolRequests, 1);
  });
  test('labels unnamed GUIDs and resolves inherited selector templates from one snapshot', async () => {
    const h = harness();
    h.symbols.set('3', { guid: '3' });
    h.symbols.set('4', { guid: '4', name: 'InheritedBread', baseAsset: '1' });
    const items = await h.complete('<ModOps><ModOp GUID="|" Merge="/"/></ModOps>',
      { path: '/ModOps', tag: 'ModOp', type: 'value', attribute: 'GUID' });
    const unnamed = items.find((item: any) => item.insertText === '3');
    assert.strictEqual(unnamed.label.label, '3');
    assert.strictEqual(unnamed.label.description, 'Asset: 3');
    const inherited = items.find((item: any) => item.insertText === '4');
    assert.ok(inherited.label.description.startsWith('Product: 4'));
    assert.ok(inherited.filterText.includes('4'));
    assert.strictEqual(h.symbolRequests, 1);
  });
  test('does not treat ordinary numeric XPath predicates or unknown GUID attributes as asset selectors', async () => {
    const h = harness();
    const scalar = await h.complete('<ModOps><ModOp Merge="/Values/Factory[Amount=\'|\']"/></ModOps>',
      { path: '/ModOps', tag: 'ModOp', type: 'value', attribute: 'Merge', lastSpecialCharacter: "'" });
    assert.strictEqual(scalar.length, 0);
    const unknown = await h.complete('<ModOps><Asset><Values><Factory><Custom GUID="|"/></Factory></Values></Asset></ModOps>',
      { path: '/Asset/Values/Factory/Custom', tag: 'Custom', type: 'value', attribute: 'GUID' });
    assert.strictEqual(unknown.length, 0);
    const explicit = await h.complete('<ModOps><ModOp Merge="/Asset[Values/Standard/GUID=\'|\']"/></ModOps>',
      { path: '/ModOps', tag: 'ModOp', type: 'value', attribute: 'Merge', lastSpecialCharacter: "'" });
    assert.strictEqual(explicit[0].insertText, '1');
    assert.strictEqual(h.symbolRequests, 1);
  });
  test('keeps ModOp structural snippets available without game metadata', async () => {
    const h = harness();
    const items = await h.complete('<ModOps>|</ModOps>', { path: '/ModOps', isModOpLevel: true });
    assert.ok(items.some((item: any) => item.label.label === 'ModOp Add'));
    assert.strictEqual(h.symbolRequests, 0);
  });
});
