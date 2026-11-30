import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { runToolSync, toolAvailable } from '../../tools/runtime';
import { canOfferAutoInclude, getAutoIncludeBlocks, getAutoIncludeEdits } from '../../features/autoIncludes';

function update(text: string, matches: string[][], ownFile = 'assets.xml', modRoot = path.resolve('mod')) {
  const edits = getAutoIncludeEdits(text, path.resolve(modRoot, ownFile), getAutoIncludeBlocks(text), matches, modRoot);
  for (const edit of edits.reverse()) {
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }
  return text;
}

const start = '<!-- auto include: assets_*.xml -->';
const end = '<!-- /auto include -->';

suite('auto include blocks', () => {
  test('leaves every unmarked file unchanged', () => {
    for (const text of ['<ModOps/>', '<ModOps><Include File="assets_old.xml" /></ModOps>', 'invalid XML']) {
      assert.strictEqual(update(text, []), text);
    }
  });

  test('maintains only the managed interior, sorts matches and is idempotent', () => {
    const before = '<ModOps>\n  <Include File="manual.xml" />\n  ' + start;
    const after = end + '\n  <!-- manual comment -->\n</ModOps>';
    const original = before + '\n  <Include File="assets_deleted.xml" />\n  ' + after;
    const expected = before + '\n  <Include File="assets_a.xml" />\n  <Include File="assets_b.xml" />\n  ' + after;
    const matches = [['assets_b.xml', 'assets_a.xml']];
    assert.strictEqual(update(original, matches), expected);
    assert.strictEqual(update(expected, matches), expected);
    assert.strictEqual(update(expected, [[]]), before + '\n  ' + after);
  });

  test('excludes self and manual includes with single quotes, entities and normalized paths', () => {
    const text = `<ModOps>\n<Include File='./sub/../assets_a&amp;b.xml' />\n${start}\n${end}\n</ModOps>`;
    const result = update(text, [['assets__index.xml', 'assets_a&b.xml', 'assets_new.xml']], 'assets__index.xml');
    assert.ok(!result.includes('File="assets__index.xml"'));
    assert.ok(!result.includes('File="assets_a'));
    assert.ok(result.includes('<Include File="assets_new.xml" />'));
    assert.ok(result.includes("<Include File='./sub/../assets_a&amp;b.xml' />"));
  });

  for (const [game, folder] of [['1800', 'data/config/export/main/asset'], ['117', 'data/base/config/export']]) {
    test(`Anno ${game}: deduplicates root-relative manual references`, () => {
      const manual = `<Include File="/${folder}/assets_a.xml" />`;
      const original = `<ModOps>\n${manual}\n${start}\n<Include File="assets_a.xml" />\n${end}\n</ModOps>`;
      const expected = `<ModOps>\n${manual}\n${start}\n<Include File="assets_b.xml" />\n${end}\n</ModOps>`;
      const matches = [['assets_a.xml', 'assets_b.xml']];
      const ownFile = path.join(folder, 'assets.xml');

      assert.strictEqual(update(original, matches, ownFile), expected);
      assert.strictEqual(update(expected, matches, ownFile), expected);
    });
  }

  test('normalizes root-relative separators, dot segments and XML entities', () => {
    const folder = 'data/config/export/main/asset';
    const reference = `/${folder}/sub/../assets_a&amp;b.xml`.replace(/\//g, '\\');
    const manual = `<Include File='${reference}' />`;
    const original = `<ModOps>\n${start}\n${end}\n${manual}\n</ModOps>`;
    const expected = `<ModOps>\n${start}\n<Include File="assets_other.xml" />\n${end}\n${manual}\n</ModOps>`;

    assert.strictEqual(update(original, [['assets_a&b.xml', 'assets_other.xml']], path.join(folder, 'assets.xml')), expected);
  });

  test('keeps different root-relative files that share a basename', () => {
    const manual = '<Include File="/other/assets_a.xml" />';
    const original = `<ModOps>\n${manual}\n${start}\n${end}\n</ModOps>`;
    const expected = `<ModOps>\n${manual}\n${start}\n<Include File="assets_a.xml" />\n${end}\n</ModOps>`;

    assert.strictEqual(update(original, [['assets_a.xml']], path.join('data', 'assets.xml')), expected);
  });

  test('excludes aliases of the containing file when resolving targets', () => {
    const original = `<ModOps>\n${start}\n${end}\n</ModOps>`;
    const expected = `<ModOps>\n${start}\n<Include File="assets_a.xml" />\n${end}\n</ModOps>`;

    assert.strictEqual(update(original, [['assets.xml', './assets.xml', 'sub/../assets.xml', 'assets_a.xml']],
      path.join('data', 'assets.xml')), expected);
  });

  test('escapes filenames and keeps compact XML inside its root', () => {
    const result = update(`<ModOps>${start}${end}</ModOps>`, [['assets_a&b"<.xml']]);
    assert.strictEqual(result, `<ModOps>${start}\n<Include File="assets_a&amp;b&quot;&lt;.xml" />\n${end}</ModOps>`);
  });

  test('preserves CRLF and indentation', () => {
    const result = update(`<ModOps>\r\n\t${start}\r\n\t${end}\r\n</ModOps>`, [['assets_a.xml']]);
    assert.strictEqual(result, `<ModOps>\r\n\t${start}\r\n\t<Include File="assets_a.xml" />\r\n\t${end}\r\n</ModOps>`);
  });

  test('deduplicates overlapping blocks in document order', () => {
    const text = `<ModOps>${start}${end}<!-- auto include: **/assets_*.xml -->${end}</ModOps>`;
    const result = update(text, [['assets_a.xml'], ['assets_a.xml', 'sub/assets_b.xml']]);
    assert.strictEqual((result.match(/File="assets_a.xml"/g) || []).length, 1);
    assert.ok(result.includes('File="sub/assets_b.xml"'));
    assert.deepStrictEqual(getAutoIncludeBlocks(text).map(block => block.pattern), ['assets_*.xml', '**/assets_*.xml']);
  });

  test('keeps matching includes in separate conditional and repeating groups', () => {
    for (const attribute of ['Condition="/Option"', 'MaxRepeat="3"', 'Skip="1"']) {
      const text = `<ModOps><Group ${attribute}>${start}${end}</Group><Group ${attribute}>${start}${end}</Group></ModOps>`;
      const result = update(text, [['assets_a.xml'], ['assets_a.xml']]);
      assert.strictEqual((result.match(/File="assets_a.xml"/g) ?? []).length, 2);
      assert.strictEqual(update(result, [['assets_a.xml'], ['assets_a.xml']]), result);
    }
  });

  test('native patching still runs the include when only the second group condition matches', function () {
    const external = path.resolve(__dirname, '../../../external');
    if (!toolAvailable(external, 'annomod')) { this.skip(); }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-conditional-includes-'));
    try {
      const file = path.join(root, 'assets.xml'), original = path.join(root, 'original.xml'), output = path.join(root, 'patched.xml');
      const source = `<ModOps><Group Condition="/AssetList/OptionA">${start}${end}</Group><Group Condition="/AssetList/OptionB">${start}${end}</Group></ModOps>`;
      fs.writeFileSync(file, update(source, [['assets_shared.xml'], ['assets_shared.xml']], 'assets.xml', root));
      fs.writeFileSync(original, '<AssetList><OptionB/></AssetList>');
      fs.writeFileSync(path.join(root, 'assets_shared.xml'), '<ModOps><ModOp Type="add" Path="/AssetList"><Loaded/></ModOp></ModOps>');
      for (const [version, game] of [[7, '1800'], [8, '117']] as const) {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify({ ModID: 'conditional-includes-test', Anno: version }));
        runToolSync(external, 'annomod', ['patch', game, '-m', root, '-o', output, original, file], { timeout: 30000 });
        assert.ok(fs.readFileSync(output, 'utf8').includes('<Loaded'));
      }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('conditional manual includes cannot suppress unconditional generated includes', () => {
    for (const attribute of ['Condition="/Option"', 'Skip="1"']) {
      const text = `<ModOps><Include File="assets_a.xml" ${attribute}/>${start}${end}</ModOps>`;
      assert.strictEqual((update(text, [['assets_a.xml']]).match(/File="assets_a.xml"/g) ?? []).length, 2);
    }
    const grouped = `<ModOps><Group Condition="/Option"><Include File="assets_a.xml"/></Group>${start}${end}</ModOps>`;
    assert.strictEqual((update(grouped, [['assets_a.xml']]).match(/File="assets_a.xml"/g) ?? []).length, 2);
  });

  test('deduplicates within one controlled scope while preserving its parent and sibling scopes', () => {
    const text = `<ModOps>${start}${end}<Group Condition="/Option"><Include File="assets_a.xml"/>${start}${end}${start}${end}</Group></ModOps>`;
    const result = update(text, [['assets_a.xml'], ['assets_a.xml', 'assets_b.xml'], ['assets_b.xml']]);
    assert.strictEqual((result.match(/File="assets_a.xml"/g) ?? []).length, 2);
    assert.strictEqual((result.match(/File="assets_b.xml"/g) ?? []).length, 1);
  });

  test('ignores markers inside comments and CDATA', () => {
    for (const text of [`<ModOps><!-- example: ${start} -->${end}</ModOps>`, `<ModOps><![CDATA[${start}${end}]]></ModOps>`]) {
      assert.strictEqual(update(text, []), text);
    }
  });

  test('leaves incomplete, nested, unmatched and invalid XML untouched', () => {
    for (const text of [
      `<ModOps>${start}</ModOps>`, `<ModOps>${end}</ModOps>`,
      `<ModOps>${start}${start}${end}${end}</ModOps>`,
      `${start}${end}<ModOps/>`, `<ModOps/>${start}${end}`,
      `<ModOps><ModOp>${start}${end}</ModOp></ModOps>`,
      `<ModOps><broken>${start}${end}</ModOps>`
    ]) {
      assert.strictEqual(update(text, [['assets_a.xml']]), text);
    }
  });

  test('offers the helper only where Include is a valid patch child', () => {
    const atCursor = (text: string) => canOfferAutoInclude('assets.xml', text.replace('|', ''), text.indexOf('|'));
    for (const text of ['<ModOps>\n  |\n</ModOps>', '<ModOps><Group><Group>\n  |\n</Group></Group></ModOps>',
      '<ModOps>\n  <aut|\n</ModOps>']) {
      assert.ok(atCursor(text), text);
    }
    for (const text of ['<ModOps><Asset><Values><Standard><Name>\n  |\n</Name></Standard></Values></Asset></ModOps>',
      '<ModOps><Asset>\n  |\n</Asset></ModOps>', '<ModOps><ModOp>\n  |\n</ModOp></ModOps>',
      '<ModOps><ModOp><Group>\n  |\n</Group></ModOp></ModOps>', '<ModOps><!--\n  |\n--></ModOps>',
      '<ModOps><![CDATA[\n  |\n]]></ModOps>', '|<ModOps/>', '<ModOps/>\n|']) {
      assert.ok(!atCursor(text), text);
    }
  });
  test('offers the snippet only in the two entry files without a marker', () => {
    assert.ok(canOfferAutoInclude('/mod/assets.xml', '<ModOps/>'));
    assert.ok(canOfferAutoInclude('/mod/assets_.xml', '<ModOps/>'));
    for (const file of ['assets__index.xml', 'assets_items.xml', 'texts_english.xml']) {
      assert.ok(!canOfferAutoInclude('/mod/' + file, '<ModOps/>'));
    }
    assert.ok(!canOfferAutoInclude('assets.xml', `<ModOps>${start}${end}</ModOps>`));
    assert.ok(!canOfferAutoInclude('assets.xml', `<ModOps>${start}</ModOps>`));
  });
});
