/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadata';
import { valueProblem } from '../../languages/xml/assetRules';

function field(name: string, dataType: string, extra: Partial<FieldDefinition> = {}): FieldDefinition { return { name, dataType, children: [], ...extra }; }
const metadata: AssetMetadata = {
  templates: new Map([['Building', { name: 'Building', properties: ['Standard', 'Factory', 'Other'] }]]),
  properties: new Map([
    ['Standard', { name: 'Standard', fields: [field('GUID', 'Integer'), field('Name', 'String')] }],
    ['Factory', { name: 'Factory', fields: [field('FreshReference', 'Asset'), field('Product', 'Integer'), field('Amount', 'Float'),
      field('Literal', 'Variable', { variableType: 'Asset' })] }],
    ['Other', { name: 'Other', fields: [field('FreshReference', 'Integer')] }]
  ]), datasets: new Map()
};

function load(relative: string, overrides: Record<string, unknown>) {
  const filename = require.resolve(relative), localRequire = createRequire(filename), exports: any = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, setTimeout, clearTimeout, require: (name: string) => name in overrides ? overrides[name] : localRequire(name) }, { filename });
  return exports;
}

function harness(game = 7) {
  const context = load('../../languages/xml/assetContext', {
    '../../editor/modContext': { getForDocument: () => ({ version: game }) }, '../../data/symbols': { SymbolRegistry: { resolve: () => undefined } }
  });
  const references = load('../../languages/xml/referenceFields', {});
  const annotations = load('../../languages/xml/decorations', {
    vscode: {}, '../../anno': { GameVersion: { Auto: 0, Anno7: 7 } }, '../../anno/xml/assets': {}, '../../data/symbols': {},
    '../../data/assetMetadata': {}, '../../editor/modContext': {}, '../../editor/formats': {}, '../../editor': {}, '../../utils/logger': {},
    './assetContext': context, './referenceFields': references
  });
  function document(source: string) {
    const cursor = source.indexOf('|'); source = source.replace('|', '');
    const lineStarts = [0, ...Array.from(source.matchAll(/\n/g), match => match.index! + 1)];
    const doc = { fileName: `/game-${game}/assets.xml`, getText: () => source,
      offsetAt: (position: { line: number; character: number }) => lineStarts[position.line] + position.character,
      positionAt(offset: number) { let line = lineStarts.length - 1; while (line && lineStarts[line] > offset) { line--; } return { line, character: offset - lineStarts[line] }; } };
    return { doc, offset: cursor < 0 ? source.length : cursor };
  }
  return {
    targets(source: string, registry: AssetMetadata | undefined = metadata) { return annotations.collectGuidAnnotationTargets(document(source).doc, registry); },
    withoutMetadata(source: string) { return annotations.collectGuidAnnotationTargets(document(source).doc, undefined); },
    selector(source: string) { const { doc, offset } = document(source); const result = context.resolveAssetContext(doc, offset); return references.selectorGuidAtPosition(doc, doc.positionAt(offset), result); }
  };
}
const asset = (body: string) => `<ModOps><Asset><Template>Building</Template><Values>${body}</Values></Asset></ModOps>`;

suite('metadata-based GUID annotations', () => {
  for (const game of [7, 8]) {
    test(`classifies references by full property path in game ${game}`, () => {
      const targets = harness(game).targets(asset('<Factory><FreshReference>15</FreshReference><Product>15</Product><Amount>1.5</Amount></Factory><Other><FreshReference>15</FreshReference></Other>'));
      assert.deepStrictEqual(Array.from(targets, (target: any) => target.guid), ['15']);
      assert.strictEqual(targets[0].kind, 'reference');
    });
    test(`uses literal Variable type and ignores variable names in game ${game}`, () => {
      const targets = harness(game).targets(asset('<Factory><Literal><Value>15</Value><IsVariable>0</IsVariable></Literal><Literal><Value>15</Value><IsVariable>1</IsVariable></Literal></Factory>'));
      assert.strictEqual(targets.length, 1);
      assert.strictEqual(targets[0].guid, '15');
    });
  }

  test('handles multiline/CDATA references and ignores examples in comments and dynamic substitutions', () => {
    const targets = harness().targets(asset('<Factory><!-- <FreshReference>99</FreshReference> --><FreshReference><![CDATA[15]]></FreshReference><FreshReference><ModValue Option="ref"/></FreshReference></Factory>'));
    assert.deepStrictEqual(Array.from(targets, (target: any) => target.guid), ['15']);
  });

  test('annotates sentinels only in declared reference fields', () => {
    const targets = harness().targets(asset('<Factory><FreshReference>0</FreshReference><FreshReference>-1</FreshReference><Product>0</Product></Factory>'));
    assert.deepStrictEqual(Array.from(targets, (target: any) => target.guid), ['0', '-1']);
  });

  test('unknown metadata suppresses guessed fields but preserves explicit base references and asset identity', () => {
    const source = '<ModOps><Asset><BaseAssetGUID>15</BaseAssetGUID><Values><Standard><GUID>123</GUID><Name>Own Asset</Name></Standard><Factory><FreshReference>99</FreshReference></Factory></Values></Asset></ModOps>';
    const targets = harness().withoutMetadata(source);
    assert.deepStrictEqual(Array.from(targets, (target: any) => [target.kind, target.guid]), [['asset', '123'], ['reference', '15']]);
    assert.strictEqual(targets[0].name, 'Own Asset');
  });

  test('asset headers use XML structure even when the identity appears beyond twenty lines', () => {
    const source = '<ModOps><Asset><Template>Building</Template>' + '\n'.repeat(30) + '<Values><Standard><GUID>123</GUID><Name>Long Asset</Name></Standard></Values></Asset></ModOps>';
    const targets = harness().targets(source);
    assert.strictEqual(targets.length, 1);
    assert.strictEqual(targets[0].kind, 'asset');
    assert.strictEqual(targets[0].name, 'Long Asset');
  });

  test('only known GUID selector tokens receive hover lookup', () => {
    const h = harness();
    assert.strictEqual(h.selector('<ModOps><ModOp GUID="1|5" Type="remove"/></ModOps>'), '15');
    assert.strictEqual(h.selector('<ModOps><ModOp Type="remove" Path="//Asset[Values/Standard/GUID=\'1|5\']/Values"/></ModOps>'), '15');
    assert.strictEqual(h.selector('<ModOps><ModOp Type="remove" Path="//Asset/Values/Factory[Amount=\'4|2\']"/></ModOps>'), undefined);
    assert.strictEqual(h.selector('<ModOps><ModOp Remove="@1|5/Factory"/></ModOps>'), '15');
  });

  test('uncertain mod-template snapshots do not generate guessed template restriction errors', () => {
    const uncertain = { ...metadata, templatesUncertain: true };
    const restricted = field('Template', 'Template', { allowedTemplates: ['Building'] });
    assert.strictEqual(valueProblem(uncertain, restricted, 'CustomModTemplate'), undefined);
    assert.ok(valueProblem(metadata, restricted, 'CustomModTemplate'));
    assert.ok(valueProblem(uncertain, field('Count', 'Integer'), 'invalid'));
    const exactWithMod = { ...metadata, templates: new Map([...metadata.templates, ['CustomModTemplate', { name: 'CustomModTemplate', properties: ['Factory'], modded: true }]]) };
    assert.ok(valueProblem(exactWithMod, restricted, 'CustomModTemplate'), 'a known unrelated mod template is not a nominal fallback');
    assert.ok(valueProblem(exactWithMod, restricted, 'MissingTemplate'));
  });
});

suite('GUID annotation lifecycle', () => {
  function lifecycle(game = 8) {
    let source = asset('<Factory><FreshReference>15</FreshReference></Factory>');
    const calls: unknown[][] = [], published: any[][] = [], listeners: Record<string, () => void> = {};
    let metadataLoader: () => Promise<AssetMetadata | undefined> = async () => metadata;
    let gameSource = '/game-source';
    let vanillaLoaded = true, targetFound = true;
    const document: any = { fileName: `/game-${game}/assets.xml`, uri: { fsPath: `/game-${game}/assets.xml` }, version: 1, isClosed: false,
      getText: () => source, positionAt: (offset: number) => ({ line: 0, character: offset }) };
    const editor: any = { document, setDecorations(type: unknown, items: unknown[]) { published.push([type, items]); } };
    const subscribe = (key: string) => (callback: () => void) => { listeners[key] = callback; return { dispose() {} }; };
    const context = loadModuleContext(game);
    const vscode = {
      Range: class { constructor(public start: unknown, public end: unknown) {} }, ThemeColor: class { constructor(public id: string) {} },
      window: { activeTextEditor: editor, visibleTextEditors: [editor], createTextEditorDecorationType: () => ({ dispose() {} }) },
      workspace: { onDidChangeConfiguration: subscribe('config') }
    };
    const annotations = load('../../languages/xml/decorations', {
      vscode, '../../anno': { GameVersion: { Auto: 0, Anno7: 7 } }, '../../anno/xml/assets': { englishWithTemplate: (symbol: any) => symbol.name },
      '../../data/symbols': { SymbolRegistry: { ensureLoaded: async () => {}, isVanillaLoaded: () => vanillaLoaded,
        onDidChangeSymbols: subscribe('symbols'), resolve(...args: unknown[]) { calls.push(args); return targetFound ? { guid: args[0], name: 'Target' } : undefined; } } },
      '../../data/assetMetadata': { getAssetMetadata: () => metadataLoader(), onDidChangeMetadata: subscribe('metadata') },
      '../../editor/modContext': { getForDocument: () => ({ version: game, modinfo: { id: 'own-mod' } }) },
      '../../editor/formats': { isAnnoXml: () => true }, '../../editor': { getGamePath: () => gameSource }, '../../utils/logger': { warn() {} }, './assetContext': context
    });
    const subscriptions: any[] = [];
    annotations.activate({ subscriptions });
    return { annotations, editor, document, calls, published, listeners, visibleEditors: vscode.window.visibleTextEditors,
      source(value: string) { gameSource = value; },
      symbols(loaded: boolean, found: boolean) { vanillaLoaded = loaded; targetFound = found; },
      change(body: string) { source = asset(body); document.version++; },
      text(value: string) { source = value; document.version++; },
      loader(callback: () => Promise<AssetMetadata | undefined>) { metadataLoader = callback; },
      dispose() { subscriptions.forEach(item => item.dispose()); } };
  }
  function loadModuleContext(game: number) {
    return load('../../languages/xml/assetContext', {
      '../../editor/modContext': { getForDocument: () => ({ version: game }) }, '../../data/symbols': { SymbolRegistry: { resolve: () => undefined } }
    });
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));

  test('publishes InfoTip labels only for 1800, even without asset metadata', async () => {
    for (const game of [5, 7, 8]) {
      const h = lifecycle(game);
      h.text('<InfoTipData><InfoElement><ElementType>8</ElementType><VisibilityElement><OperatorType/><CompareOperator/><ResultType><ResultType>1</ResultType></ResultType></VisibilityElement></InfoElement></InfoTipData>');
      h.loader(async () => undefined); h.annotations.refresh(h.editor); await settle();
      assert.deepStrictEqual(Array.from(h.published[0][1], (item: any) => item.renderOptions.after.contentText), game === 7 ? ['Container', 'And', 'Equal', 'Int'] : []);
      h.dispose();
    }
  });

  test('resolves annotations using the document game and source path', async () => {
    const h = lifecycle(8); h.annotations.refresh(h.editor); await settle();
    assert.deepStrictEqual(h.calls, [['15', 8, '/game-8/assets.xml']]);
    assert.strictEqual(h.published[0][1][0].renderOptions.after.contentText, 'Target');
    h.dispose();
  });

  test('only labels missing GUIDs as unknown after game symbols load, retaining local matches', async () => {
    for (const game of [5, 7, 8]) {
      const h = lifecycle(game);
      h.text('<ModOps><ModOp GUID="42"><Asset><BaseAssetGUID>42</BaseAssetGUID></Asset></ModOp></ModOps>');
      h.symbols(false, false);
      h.annotations.refresh(h.editor); await settle();
      assert.strictEqual(h.published[0][1].length, 0, 'unavailable game data is not an unknown GUID');
      h.symbols(false, true);
      h.annotations.refresh(h.editor); await settle();
      assert.deepStrictEqual(Array.from(h.published[2][1], (item: any) => item.renderOptions.after.contentText), ['Target', 'Target']);
      h.symbols(true, false);
      h.annotations.refresh(h.editor); await settle();
      assert.deepStrictEqual(Array.from(h.published[4][1], (item: any) => item.renderOptions.after.contentText), ['(unknown GUID)', '(unknown GUID)']);
      h.dispose();
    }
  });

  test('a metadata event refreshes the active editor after definitions become available', async () => {
    const h = lifecycle(); h.loader(async () => undefined); h.annotations.refresh(h.editor); await settle();
    assert.strictEqual(h.published[0][1].length, 0);
    h.loader(async () => metadata); h.listeners.metadata(); await settle();
    assert.strictEqual(h.published[2][1].length, 1);
    h.dispose();
  });

  test('edits and closed documents cannot receive late annotation results', async () => {
    const h = lifecycle(); let release: (value: AssetMetadata) => void = () => {};
    h.loader(() => new Promise(resolve => { release = resolve; })); h.annotations.refresh(h.editor);
    h.change('<Factory><Product>15</Product></Factory>'); h.loader(async () => metadata); h.annotations.refresh(h.editor); await settle();
    release(metadata); await settle();
    assert.strictEqual(h.published.length, 2); assert.strictEqual(h.published[0][1].length, 0);
    h.loader(() => new Promise(resolve => { release = resolve; })); h.annotations.refresh(h.editor);
    h.document.isClosed = true; release(metadata); await settle();
    assert.strictEqual(h.published.length, 2);
    h.dispose();
  });

  test('source changes discard results even without a text edit', async () => {
    const h = lifecycle(); let release: (value: AssetMetadata) => void = () => {};
    h.loader(() => new Promise(resolve => { release = resolve; })); h.annotations.refresh(h.editor);
    h.source('/different-install'); release(metadata); await settle();
    assert.strictEqual(h.published.length, 0);
    h.dispose();
  });

  test('symbol changes refresh every visible split editor with a debounce', async () => {
    const h = lifecycle();
    h.visibleEditors.push({ ...h.editor, document: { ...h.document, fileName: '/game-8/second.xml', uri: { fsPath: '/game-8/second.xml' } } });
    h.listeners.symbols(); h.listeners.symbols();
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.strictEqual(h.published.length, 4);
    assert.deepStrictEqual(h.calls, [['15', 8, '/game-8/assets.xml'], ['15', 8, '/game-8/second.xml']]);
    h.dispose();
  });
});
