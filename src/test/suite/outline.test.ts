import * as assert from 'assert';
import type * as vscode from 'vscode';

import { AssetsTocProvider } from '../../languages/xml/outline';
import { AssetsDocument } from '../../anno/xml';
import { GameVersion } from '../../anno';
import { getElementRange } from '../../editor/text';

const text = `<ModOps>
  <ModOp Type="add">
    <Asset>
      <Template>Template1</Template>
      <Values>
        <Standard>
          <GUID>123</GUID>
          <Name>Name2</Name>
        </Standard>
      </Values>
    </Asset>
  </ModOp>
</ModOps>`;

suite('outline tests', () => {
  test('asset names, template details and GUIDs', async () => {

    const provider = new AssetsTocProvider(AssetsDocument.from(text, GameVersion.Anno7));
    const toc = provider.getToc();

    assert.strictEqual(toc ? toc[1].text : undefined, "ModOp");
    assert.strictEqual(toc ? toc[1].detail : undefined, "add");
    assert.strictEqual(toc ? toc[2].text : undefined, "Name2");
    assert.strictEqual(toc ? toc[2].detail : undefined, "Template1");
    assert.strictEqual(toc ? toc[2].guid : undefined, "123");
  });

  test('section comments', async () => {
    const text = `<ModOps>
      <!-- # Section 1 -->
      <ModOp Type="add" />
      <!-- # Section 2 -->
      <Group />
      <!-- # Section 3 -->
      <Include />
    </ModOps>`;

    const provider = new AssetsTocProvider(AssetsDocument.from(text, GameVersion.Anno7));
    const toc = provider.getToc();

    assert.strictEqual(toc ? toc[0].text : undefined, "Section 1");
    assert.strictEqual(toc ? toc[1].text : undefined, "ModOp");
    assert.strictEqual(toc ? toc[1].detail : undefined, "add");
    assert.strictEqual(toc ? toc[2].text : undefined, "Section 2");
    assert.strictEqual(toc ? toc[3].text : undefined, "Section 3");
    assert.strictEqual(toc ? toc[4].text : undefined, "<file>");
  });

  test('sub-section comments', async () => {
    const text = `<ModOps>
      <!-- # Lists -->
      <Group>
        <!-- After Coats -->
        <Group />
        <!-- After Furs -->
        <Group />
      </Group>
    </ModOps>`;

    const provider = new AssetsTocProvider(AssetsDocument.from(text, GameVersion.Anno7));
    const toc = provider.getToc();

    assert.strictEqual(toc ? toc[0].text : undefined, "Lists");
    assert.strictEqual(toc ? toc[1].text : undefined, "After Coats");
    assert.strictEqual(toc ? toc[2].text : undefined, "After Furs");
  });
});

function selected(source: string, range: vscode.Range) {
  const offset = (position: vscode.Position) => source.split('\n').slice(0, position.line)
    .reduce((total, line) => total + line.length + 1, 0) + position.character;
  return source.slice(offset(range.start), offset(range.end));
}

suite('outline element ranges', () => {
  const cases = [
    ['paired', '<ModOp Type="add"><Item /></ModOp>'],
    ['self-closing', '<ModOp Type="add" />'],
    ['multiline', '<ModOp Type="add">\n    <Item />\n  </ModOp>'],
    ['CRLF and multiline opening tag', '<ModOp\r\n    Type="add">\r\n    <Item />\r\n  </ModOp>']
  ];
  for (const [name, elementText] of cases) {
    test(`includes the complete ${name} element and excludes its sibling`, () => {
      const source = `<ModOps>\n  ${elementText}\n  <Include File="sibling.xml" />\n</ModOps>`;
      const doc = AssetsDocument.from(source, GameVersion.Anno7)!;
      const element = doc.content.childNamed('ModOp')!;

      assert.strictEqual(doc.getEndOffset(element), source.indexOf(elementText) + elementText.length);
      assert.strictEqual(selected(source, getElementRange(element, doc)), elementText);
      const entry = new AssetsTocProvider(doc).getToc()!.find(item => item.detail === 'add')!;
      assert.strictEqual(selected(source, entry.range!), elementText);
    });
  }

  test('pairs nested elements with identical names independently', () => {
    const child = '<Group><Include File="nested.xml" /></Group>';
    const parent = `<Group>${child}<Include File="sibling.xml" /></Group>`;
    const source = `<ModOps>${parent}</ModOps>`;
    const doc = AssetsDocument.from(source, GameVersion.Anno7)!;
    const outer = doc.content.childNamed('Group')!;
    const inner = outer.childNamed('Group')!;

    assert.strictEqual(selected(source, getElementRange(outer, doc)), parent);
    assert.strictEqual(selected(source, getElementRange(inner, doc)), child);
    assert.strictEqual(doc.getEndOffset(doc.content), source.length);
  });

  test('ignores apparent closing tags in comments, CDATA and attribute values', () => {
    const elementText = `<ModOp Type="add" Condition="'>' != ''"><!-- </ModOp> --><![CDATA[</ModOp>]]></ModOp>`;
    const source = `<ModOps>${elementText}</ModOps>\n`;
    const doc = AssetsDocument.from(source, GameVersion.Anno7)!;

    assert.strictEqual(selected(source, getElementRange(doc.content.childNamed('ModOp')!, doc)), elementText);
    assert.strictEqual(doc.getEndOffset(doc.content), source.length - 1);
  });
});
