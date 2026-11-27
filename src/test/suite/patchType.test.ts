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
