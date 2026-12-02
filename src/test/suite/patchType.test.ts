import * as assert from 'assert';
import * as path from 'path';

import { GameVersion } from '../../anno';
import { AssetsDocument, getInvalidAttributes, getPatchType, PatchType } from '../../anno/xml';
import { getTagInfos } from '../../languages/xml/modops';

suite('XML patch types', () => {
  test('recognizes asset entry files and assets_ split files', () => {
    for (const file of ['assets.xml', 'assets_.xml', 'assets_example.xml', 'assets_buildings.xml', 'assets__index.xml']) {
      assert.strictEqual(getPatchType(path.join('mod', 'data', 'config', 'export', 'main', 'asset', file)), 'assets', file);
    }
  });

  test('preserves include, template, text, infotip and unknown file types', () => {
    const cases: [string, PatchType][] = [
      ['patch.include.xml', 'assets'],
      ['templates.xml', 'templates'],
      [path.join('data', 'config', 'gui', 'texts_english.xml'), 'texts'],
      [path.join('data', 'infotips', 'export.bin.xml'), 'infotips'],
      ['unknown.xml', 'generic'],
      ['assets_notes.txt', 'generic'],
      ['assets_buildings.xml.bak', 'generic']
    ];
    for (const [file, type] of cases) {
      assert.strictEqual(getPatchType(file), type, file);
    }
    assert.strictEqual(getPatchType(), 'generic');
  });

  for (const game of [GameVersion.Anno7, GameVersion.Anno8]) {
    test(`Anno ${game}: accepts GUID attributes in split asset documents`, () => {
      const document = AssetsDocument.from('<ModOps><ModOp Type="merge" GUID="123" Path="/" /></ModOps>',
        game, path.join('mod', 'assets_example.xml'))!;

      assert.strictEqual(document.type, 'assets');
      assert.deepStrictEqual(getInvalidAttributes(document.content.childNamed('ModOp')!,
        getTagInfos(game).ModOp.attributes, document.type), []);
    });
  }
});

suite('ModOp attribute validation', () => {
  function validate(game: GameVersion, file: string, attributes: string) {
    const document = AssetsDocument.from(`<ModOps><ModOp ${attributes} /></ModOps>`, game, file)!;
    return getInvalidAttributes(document.content.childNamed('ModOp')!, getTagInfos(game).ModOp.attributes, document.type);
  }

  test('Anno 2070 shares the 117 attributes and accepts short selectors', () => {
    assert.strictEqual(getTagInfos(GameVersion.Anno5), getTagInfos(GameVersion.Anno8));
    for (const attribute of ['Replace', 'Merge', 'Add', 'Remove', 'Append', 'Prepend']) {
      assert.deepStrictEqual(validate(GameVersion.Anno5, 'assets.xml', `${attribute}="@10035/Warehouse/Capacity"`), []);
    }
    assert.deepStrictEqual(validate(GameVersion.Anno7, 'assets.xml', 'Replace="@10035/Warehouse/Capacity"'),
      [{ name: 'Replace', wrongType: false }]);
  });

  test('Anno 117: accepts GUID in infotip patches', () => {
    assert.deepStrictEqual(validate(GameVersion.Anno8, path.join('data', 'infotips', 'export.bin.xml'), 'GUID="123"'), []);
  });

  test('Anno 117: rejects GUID in unsupported patch types', () => {
    for (const file of ['templates.xml', path.join('gui', 'texts_english.xml'), 'unknown.xml']) {
      assert.deepStrictEqual(validate(GameVersion.Anno8, file, 'GUID="123"'), [{ name: 'GUID', wrongType: true }], file);
    }
  });

  test('Anno 1800: still rejects GUID in infotip patches', () => {
    assert.deepStrictEqual(validate(GameVersion.Anno7, path.join('data', 'infotips', 'export.bin.xml'), 'GUID="123"'),
      [{ name: 'GUID', wrongType: true }]);
  });

  test('preserves attributes without a patch-type restriction', () => {
    for (const game of [GameVersion.Anno7, GameVersion.Anno8]) {
      assert.deepStrictEqual(validate(game, 'unknown.xml', 'Type="merge" Path="/" Condition="1" Skip="0"'), []);
    }
  });

  test('still distinguishes unknown attributes from wrong patch types', () => {
    assert.deepStrictEqual(validate(GameVersion.Anno8, 'assets.xml', 'Unknown="1"'), [{ name: 'Unknown', wrongType: false }]);
  });

  test('preserves restrictions for other typed attributes', () => {
    for (const game of [GameVersion.Anno7, GameVersion.Anno8]) {
      assert.deepStrictEqual(validate(game, 'templates.xml', 'Template="Building"'), []);
      assert.deepStrictEqual(validate(game, 'assets.xml', 'Template="Building"'), [{ name: 'Template', wrongType: true }]);
    }
  });
});
