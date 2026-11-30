/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import type * as vscode from 'vscode';
import type * as Context from '../../languages/xml/assetContext';

function loadContext(): typeof Context {
  const filename = require.resolve('../../languages/xml/assetContext');
  const exports = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require(name: string) {
    if (name === '../../editor/modContext') { return { getForDocument: () => ({ version: 8 }) }; }
    if (name === '../../data/symbols') { return { SymbolRegistry: { resolve: () => undefined } }; }
    if (name === './selectorPaths') { return require('../../languages/xml/selectorPaths'); }
    throw new Error(`Unexpected dependency ${name}`);
  } }, { filename });
  return exports as typeof Context;
}

suite('template XML context', () => {
  const { parseXml, resolveAssetContext } = loadContext();
  function context(marked: string, resolveGuid?: Context.ContextOptions['resolveGuid']) {
    const offset = marked.indexOf('|');
    const source = marked.slice(0, offset) + marked.slice(offset + 1);
    const document = { getText: () => source } as vscode.TextDocument;
    return resolveAssetContext(document, offset, undefined, { resolveGuid });
  }
  const asset = (body: string) => `<ModOps><Asset><Template>Building</Template><Values>${body}</Values></Asset></ModOps>`;

  test('keeps scalar Asset references in their owning property context', () => {
    const value = context(asset('<Factory><Targets><Item><Asset>1|</Asset></Item></Targets></Factory>'));
    assert.strictEqual(value.kind, 'value');
    assert.strictEqual(value.propertyName, 'Factory');
    assert.strictEqual(Array.from(value.fieldPath).join('/'), 'Targets/Item/Asset');
    for (const attributes of ['Type="replace" GUID="1" Path="/Values/Factory/Targets/Item/Asset"',
      'GUID="1" Replace="/Factory/Targets/Item/Asset"']) {
      const patch = context(`<ModOps><ModOp ${attributes}><Asset>1|</Asset></ModOp></ModOps>`);
      assert.strictEqual(patch.propertyName, 'Factory');
      assert.strictEqual(Array.from(patch.fieldPath).join('/'), 'Targets/Item/Asset');
    }
  });

  test('keeps a usable tree and exact errors for mismatched closing tags', () => {
    const source = '<ModOps><Asset><Values></Asset></ModOps>';
    const tree = parseXml(source);
    assert.strictEqual(tree.roots[0].children[0].name, 'Asset');
    assert.strictEqual(tree.problems.length, 1);
    assert.strictEqual(source.slice(tree.problems[0].start, tree.problems[0].end), 'Values');
  });

  test('ignores markup in comments and CDATA and handles quoted angle brackets', () => {
    const source = '<ModOps><!-- <Bogus/> --><Group Condition="1 > 0"><![CDATA[<fake>]]><Asset /></Group></ModOps>';
    const tree = parseXml(source);
    assert.strictEqual(tree.problems.length, 0);
    const group = tree.roots[0].children[0];
    assert.strictEqual(group.attributes.Condition, '1 > 0');
    assert.strictEqual(group.text, '<fake>');
    assert.strictEqual(group.children[0].name, 'Asset');
    assert.strictEqual(context('<ModOps><!-- <As|set> --></ModOps>').kind, 'none');
  });

  test('reports duplicate attributes, invalid entities, and extra roots', () => {
    const tree = parseXml('<A X="a" X="b">bad & value</A><B/>');
    assert.strictEqual(tree.problems.length, 3);
  });

  test('rejects closing-tag junk and adjacent attributes but still parses following children', () => {
    const source = '<A first="one"second="two"><B /></A bogus>';
    const tree = parseXml(source);
    assert.strictEqual(tree.problems.length, 2);
    assert.ok(tree.problems.some(problem => problem.message.includes('separated by whitespace')));
    assert.ok(tree.problems.some(problem => problem.message.includes('Closing tags')));
    assert.strictEqual(tree.roots[0].children[0].name, 'B');
    assert.strictEqual(tree.roots[0].attributes.second, 'two');
    assert.strictEqual(parseXml('<A / >').problems.length, 1);
    assert.strictEqual(parseXml('<A><!--bad---></A>').problems.length, 1);
  });

  test('recovers from a literal opening bracket inside an attribute', () => {
    const tree = parseXml('<A first="<"><B /></A>');
    assert.ok(tree.problems.some(problem => problem.message.includes('literal "<"')));
    assert.strictEqual(tree.roots[0].name, 'A');
    assert.strictEqual(tree.roots[0].children[0].name, 'B');
  });

  test('validates entities in attributes and text with exact raw ranges', () => {
    for (const entity of ['&AMP;', '&unknown;', '&#0;', '&#xD800;', '&#xFFFE;', '&#x110000;', '&#x;', '&#12a;']) {
      for (const source of [`<A value="${entity}"/>`, `<A>${entity}</A>`]) {
        const tree = parseXml(source);
        assert.strictEqual(tree.problems.length, 1, source);
        assert.strictEqual(tree.problems[0].start, source.indexOf('&'), source);
        assert.ok(tree.problems[0].end <= source.indexOf('&') + entity.length, source);
      }
    }
  });

  test('accepts valid entity references and supplementary Unicode characters', () => {
    const tree = parseXml('<A value="&amp;&lt;&gt;&quot;&apos;&#9;&#x1F600;">😀 &#x10FFFF;</A>');
    assert.strictEqual(tree.problems.length, 0);
    assert.strictEqual(tree.roots[0].attributes.value, '&<>"\'\t😀');
  });

  test('rejects raw control characters, unpaired surrogates and forbidden CDATA closing text', () => {
    for (const value of ['\u0000', '\u0001', '\ud800', '\uffff', ']]>']) {
      assert.strictEqual(parseXml(`<A>${value}</A>`).problems.length, 1, JSON.stringify(value));
    }
  });

  test('reports empty documents and unterminated DOCTYPE declarations', () => {
    for (const source of ['', '  \n', '<?xml version="1.0"?>', '<!-- comment -->']) {
      assert.ok(parseXml(source).problems.some(problem => problem.message.includes('root element')), source);
    }
    assert.ok(parseXml('<!DOCTYPE A [<!ENTITY name "value">').problems.some(problem => problem.message.includes('Unclosed DOCTYPE')));
  });

  test('accepts DOCTYPE quoted brackets and declared entities without expanding them', () => {
    const tree = parseXml('<!DOCTYPE A [<!ENTITY example "bracket ] >"><!ENTITY external SYSTEM "file:///missing">]><A>&example;&external;</A>');
    assert.strictEqual(tree.problems.length, 0);
    assert.strictEqual(tree.roots[0].text, '&example;&external;');
    assert.strictEqual(parseXml('<A/><!DOCTYPE A>').problems.length, 1);
  });

  test('resolves property suggestions on blank lines and after a bare opening bracket', () => {
    for (const cursor of ['\n  |\n', '<|']) {
      const result = context(asset(cursor));
      assert.deepStrictEqual(Array.from(result.templateNames), ['Building']);
      assert.strictEqual(result.propertyName, undefined);
      assert.deepStrictEqual(Array.from(result.fieldPath), []);
    }
  });

  test('partial tag completion describes its parent and replaces only the tag name', () => {
    const marked = asset('<Standard><Na|me /></Standard>');
    const result = context(marked);
    assert.strictEqual(result.kind, 'tag');
    assert.strictEqual(result.propertyName, 'Standard');
    assert.deepStrictEqual(Array.from(result.fieldPath), []);
    assert.strictEqual(marked.replace('|', '').slice(result.replaceStart, result.replaceEnd), 'Name');
  });

  test('nested fields and empty leaf values retain their complete semantic path', () => {
    const result = context(asset('<Factory><Inputs><Item><Amount>|</Amount></Item></Inputs></Factory>'));
    assert.strictEqual(result.kind, 'value');
    assert.strictEqual(result.propertyName, 'Factory');
    assert.deepStrictEqual(Array.from(result.fieldPath), ['Inputs', 'Item', 'Amount']);
  });

  test('recognizes template names even when Template follows the cursor', () => {
    const result = context('<Asset><Values><|</Values><Template>Building</Template></Asset>');
    assert.deepStrictEqual(Array.from(result.templateNames), ['Building']);
  });

  test('resolves local base chains and protects against inheritance cycles', () => {
    const local = '<Asset><Template>Building</Template><Values><Standard><GUID>1</GUID></Standard></Values></Asset>';
    const derived = '<Asset><BaseAssetGUID>1</BaseAssetGUID><Values><|</Values></Asset>';
    assert.deepStrictEqual(Array.from(context(`<ModOps>${local}${derived}</ModOps>`).templateNames), ['Building']);
    const cycle = context('<Asset><BaseAssetGUID>1</BaseAssetGUID><Values><|</Values></Asset>', guid => ({ baseAsset: guid === '1' ? '2' : '1' }));
    assert.strictEqual(cycle.uncertain, true);
  });

  test('legacy GUID paths begin at Asset while shortcut paths begin at Values', () => {
    const resolve = () => ({ template: 'Building' });
    const legacy = context('<ModOps><ModOp GUID="1" Type="add" Path="/Values/Standard"><|</ModOp></ModOps>', resolve);
    const shortcut = context('<ModOps><ModOp GUID="1" Add="/Standard"><|</ModOp></ModOps>', resolve);
    for (const result of [legacy, shortcut]) {
      assert.strictEqual(result.propertyName, 'Standard');
      assert.deepStrictEqual(Array.from(result.fieldPath), []);
      assert.deepStrictEqual(Array.from(result.templateNames), ['Building']);
    }
  });

  test('replacement and sibling bodies use the selected node parent', () => {
    for (const operation of ['Replace', 'Append', 'Prepend']) {
      const result = context(`<ModOps><ModOp GUID="1" ${operation}="/Standard/Name"><|</ModOp></ModOps>`, () => ({ template: 'Building' }));
      assert.strictEqual(result.propertyName, 'Standard');
      assert.deepStrictEqual(Array.from(result.fieldPath), []);
    }
  });

  test('handles absolute XPath GUID predicates without splitting predicate slashes', () => {
    const result = context(`<ModOps><ModOp Type="add" Path="//Asset[Values/Standard/GUID='42']/Values/Standard"><|</ModOp></ModOps>`, () => ({ template: 'Building' }));
    assert.strictEqual(result.propertyName, 'Standard');
    assert.deepStrictEqual(Array.from(result.templateNames), ['Building']);
    assert.strictEqual(result.uncertain, false);
  });

  test('property and @GUID shortcuts retain their metadata path', () => {
    assert.strictEqual(context('<ModOps><ModOp Property="Factory" Add="/Inputs"><|</ModOp></ModOps>').propertyName, 'Factory');
    const result = context('<ModOps><ModOp Add="@42/Standard"><|</ModOp></ModOps>', () => ({ template: 'Building' }));
    assert.strictEqual(result.propertyName, 'Standard');
  });

  test('arbitrary XPath does not claim a definite template context', () => {
    const result = context('<ModOps><ModOp Add="//Values/*[position() > 1]"><|</ModOp></ModOps>');
    assert.strictEqual(result.uncertain, true);
    assert.strictEqual(result.pathUncertain, true);
  });

  test('an unresolved template does not make a known property path ambiguous', () => {
    const result = context('<ModOps><ModOp Property="Factory" Add="/Inputs"><|</ModOp></ModOps>');
    assert.strictEqual(result.uncertain, true);
    assert.strictEqual(result.pathUncertain, false);
    assert.deepStrictEqual(Array.from(result.fieldPath), ['Inputs']);
  });

  test('multiline attribute values with greater-than signs keep the cursor context', () => {
    const result = context('<ModOps><ModOp\n Condition="1 > |0"\n Add="/" /></ModOps>');
    assert.strictEqual(result.kind, 'attribute');
    assert.strictEqual(result.attributeName, 'Condition');
  });

  test('XPath quotes inside an attribute do not hide its cursor context', () => {
    const result = context(`<ModOps><ModOp Condition="1 > 0" Add="//Asset[Template='Building']/Values/|" /></ModOps>`);
    assert.strictEqual(result.kind, 'attribute');
    assert.strictEqual(result.attributeName, 'Add');
  });

  test('semantic validation retains self-closing property and field nodes', () => {
    const source = asset('<Standard><Name /></Standard>');
    const tree = parseXml(source);
    const node = tree.roots[0].children[0].children[1].children[0].children[0];
    const result = loadContext().contextForNode({ getText: () => source } as vscode.TextDocument, node, tree);
    assert.strictEqual(result.propertyName, 'Standard');
    assert.deepStrictEqual(Array.from(result.fieldPath), ['Name']);
    assert.strictEqual(result.node?.name, 'Name');
  });
});
