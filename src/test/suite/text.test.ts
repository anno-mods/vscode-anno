import * as assert from 'assert';
import * as xmldoc from 'xmldoc';
import type * as vscode from 'vscode';

import type { AssetsDocument } from '../../anno/xml';
import { getAttributeNameRange, getAttributeValueRange } from '../../editor/text';
import { TextLines } from '../../utils/text';

function fixture(source: string) {
  const content = new xmldoc.XmlDocument(source);
  return { content, textLines: new TextLines(source) } as AssetsDocument;
}

function selected(source: string, range: vscode.Range) {
  const offset = (position: vscode.Position) => {
    const lines = source.split('\n');
    return lines.slice(0, position.line).reduce((total, line) => total + line.length + 1, 0) + position.character;
  };
  return source.slice(offset(range.start), offset(range.end));
}

suite('XML attribute ranges', () => {
  for (const quote of ['"', "'"]) {
    test(`locates ${quote}-quoted include values with spaces and tabs`, () => {
      for (const whitespace of ['', ' ', '\t']) {
        for (const value of ['missing.xml', 'File']) {
          const source = `<ModOps><Include\tFile${whitespace}=${whitespace}${quote}${value}${quote} /></ModOps>`;
          const doc = fixture(source);
          const element = doc.content.childNamed('Include')!;
          const range = getAttributeValueRange(element, 'File', doc);

          assert.strictEqual(selected(source, range), value);
          assert.strictEqual(range.start.character, source.indexOf(quote + value + quote) + 1);
          assert.strictEqual(selected(source, getAttributeNameRange(element, 'File', doc)), 'File');
        }
      }
    });

    test(`falls back to the attribute name for an empty ${quote}-quoted value`, () => {
      const source = `<ModOps><Include File = ${quote}${quote} /></ModOps>`;
      const doc = fixture(source);
      assert.strictEqual(selected(source, getAttributeValueRange(doc.content.childNamed('Include')!, 'File', doc)), 'File');
    });
  }

  for (const eol of ['\n', '\r\n']) {
    test(`locates attributes across ${JSON.stringify(eol)} line breaks`, () => {
      const source = ['<ModOps>', '  <Include', '\tFile', '    =', "    'missing.xml'", '  />', '</ModOps>'].join(eol);
      const doc = fixture(source);
      const element = doc.content.childNamed('Include')!;
      const name = getAttributeNameRange(element, 'File', doc);
      const value = getAttributeValueRange(element, 'File', doc);

      assert.strictEqual(selected(source, name), 'File');
      assert.strictEqual(name.start.line, 2);
      assert.strictEqual(name.start.character, 1);
      assert.strictEqual(selected(source, value), 'missing.xml');
      assert.strictEqual(value.start.line, 4);
      assert.strictEqual(value.start.character, 5);
    });
  }

  test('uses the requested element when multiple includes share a line', () => {
    const source = '<ModOps><Include File="first.xml"/><Include File="second.xml"/></ModOps>';
    const doc = fixture(source);
    const range = getAttributeValueRange(doc.content.childrenNamed('Include')[1], 'File', doc);
    assert.strictEqual(selected(source, range), 'second.xml');
  });

  test('ignores attribute lookalikes inside other values and longer names', () => {
    const source = `<ModOps><Include Condition='File="fake.xml" > 0' OtherFile="other.xml" File="missing.xml" /></ModOps>`;
    const doc = fixture(source);
    const element = doc.content.childNamed('Include')!;
    assert.strictEqual(selected(source, getAttributeValueRange(element, 'File', doc)), 'missing.xml');
    assert.strictEqual(getAttributeNameRange(element, 'File', doc).start.character, source.lastIndexOf('File='));
  });

  test('selects the raw XML value including escaped entities', () => {
    const source = `<ModOps><Include File='missing&amp;other.xml' /></ModOps>`;
    const doc = fixture(source);
    assert.strictEqual(selected(source, getAttributeValueRange(doc.content.childNamed('Include')!, 'File', doc)), 'missing&amp;other.xml');
  });

  test('falls back to the tag name when the attribute is absent', () => {
    const source = '<ModOps><Include /></ModOps>';
    const doc = fixture(source);
    const element = doc.content.childNamed('Include')!;
    assert.strictEqual(selected(source, getAttributeValueRange(element, 'File', doc)), 'Include');
    assert.strictEqual(selected(source, getAttributeNameRange(element, 'File', doc)), 'Include');
  });
});
