import * as assert from 'assert';
import { parseSelectorPath, resolveSelectorContexts } from '../../languages/xml/selectorPaths';
import type { AssetContext } from '../../languages/xml/assetContext';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadataModel';

suite('bounded metadata selector paths', () => {
  const field = (name: string, children: FieldDefinition[] = []): FieldDefinition => ({ name, dataType: children.length ? 'Struct' : 'String', children });
  const metadata: AssetMetadata = { templates: new Map(), datasets: new Map(), properties: new Map([
    ['Cost', { name: 'Cost', fields: [field('Points')] }],
    ['Feature', { name: 'Feature', fields: [field('Config', [field('A', [field('Target')]), field('B', [field('Target')]), field('C', [field('Target')])])] }]
  ]) };
  function resolve(path: string, body: string[] = [], sibling = false) {
    return resolveSelectorContexts(metadata, { selectorPath: { ...parseSelectorPath(path), body, sibling }, fieldPath: [] } as unknown as AssetContext);
  }
  test('balanced filters preserve slashes, brackets, quoted delimiters and nested predicates', () => {
    const parsed = parseSelectorPath(`/Values/Feature/Config[A[@Name='a/b]'] and not(B[Value='x'])]/*`);
    assert.strictEqual(parsed.supported, true);
    assert.deepStrictEqual(parsed.steps.map(step => step.names), [['Values'], ['Feature'], ['Config'], undefined]);
  });
  test('normalizes matching merge wrappers separately for each wildcard candidate', () => {
    const result = resolveSelectorContexts(metadata, { selectorPath: {
      ...parseSelectorPath('/Values/Feature/Config/*[self::A or self::B]'),
      body: ['A', 'Target'], sibling: false, legacyMerge: true
    }, fieldPath: [] } as unknown as AssetContext);
    assert.strictEqual(result.complete, true);
    assert.deepStrictEqual(result.contexts.map(context => context.fieldPath), [['Config', 'A', 'Target'], ['Config', 'B', 'A', 'Target']]);
  });
  test('only provable positive self alternatives narrow wildcard children', () => {
    const finite = resolve(`/Values/Feature/Config/*[(self::A and not(@X='0')) or (self::B and @X='1')]`, ['Target']);
    assert.strictEqual(finite.complete, true);
    assert.deepStrictEqual(finite.contexts.map(context => context.fieldPath), [['Config', 'A', 'Target'], ['Config', 'B', 'Target']]);
    for (const predicate of ['not(self::A)', 'self::A or @X', "@Value='self::A'"]) {
      assert.strictEqual(resolve(`/Values/Feature/Config/*[${predicate}]`).contexts.length, 3);
    }
  });
  test('descendant property anchors and parent steps resolve property-relative fields', () => {
    const result = resolve('//Cost', ['Points']);
    assert.strictEqual(result.complete, true);
    assert.strictEqual(result.contexts[0].propertyName, 'Cost');
    assert.deepStrictEqual(result.contexts[0].fieldPath, ['Points']);
    assert.deepStrictEqual(resolve('/Values/Feature/Config/A/Target/..').contexts[0].fieldPath, ['Config', 'A']);
    assert.deepStrictEqual(resolve('/Values/Feature/Config/A/Target', ['Target'], true).contexts[0].fieldPath, ['Config', 'A', 'Target']);
  });
  test('scoped descendant searches retain their ancestor and synthetic vector wrappers', () => {
    const scoped = resolve('/Values/Feature/Config/A//Target');
    assert.strictEqual(scoped.complete, true);
    assert.deepStrictEqual(scoped.contexts.map(context => context.fieldPath), [['Config', 'A', 'Target']]);
    const vectorMetadata: AssetMetadata = { ...metadata, properties: new Map([
      ['VectorProperty', { name: 'VectorProperty', fields: [{ name: 'Entries', dataType: 'Vector', children: [field('Target')] }] }]
    ]) };
    for (const [name, expected] of [['Target', ['Entries', 'Item', 'Target']], ['InheritedIndex', ['Entries', 'Item', 'VectorElement', 'InheritedIndex']]] as const) {
      const result = resolveSelectorContexts(vectorMetadata, { selectorPath: { ...parseSelectorPath(`/Values/VectorProperty//${name}`), body: [], sibling: false } } as unknown as AssetContext);
      assert.strictEqual(result.complete, true);
      assert.deepStrictEqual(result.contexts.map(context => context.fieldPath), [[...expected]]);
    }
    // Alternate export roots are deliberately unresolved, never guessed.
    assert.strictEqual(resolve('/AssetList/Assets/Asset/Values/Feature/*').complete, false);
  });
  test('unsupported, incomplete and excessive paths stay unresolved', () => {
    for (const path of ['/Values/Feature[', '/Values/following::Feature', '/Values/Feature | /Values/Cost', '/Values/$Property']) {
      assert.strictEqual(resolve(path).complete, false);
    }
    const many = { ...metadata, properties: new Map(Array.from({ length: 65 }, (_, i) => [`P${i}`, { name: `P${i}`, fields: [] }])) };
    assert.strictEqual(resolveSelectorContexts(many, { selectorPath: { ...parseSelectorPath('/Values/*'), body: [], sibling: false } } as unknown as AssetContext).complete, false);
  });
  test('cache retains no document identity and evicts by entry and total text bounds', () => {
    const first = parseSelectorPath('/Values/Cost');
    assert.strictEqual(parseSelectorPath('/Values/Cost'), first);
    for (let i = 0; i < 129; i++) { parseSelectorPath(`/Values/P${i}`); }
    assert.notStrictEqual(parseSelectorPath('/Values/Cost'), first);
    const second = parseSelectorPath('/Values/Cost');
    for (let i = 0; i < 40; i++) { parseSelectorPath(`/Values/Cost[@Name='${'x'.repeat(1000)}${i}']`); }
    assert.notStrictEqual(parseSelectorPath('/Values/Cost'), second);
    const long = '/Values/Cost[' + 'x'.repeat(4096) + ']';
    assert.strictEqual(parseSelectorPath(long).supported, false);
    assert.notStrictEqual(parseSelectorPath(long), parseSelectorPath(long));
  });
});
