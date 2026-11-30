/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as xmldoc from 'xmldoc';
import * as sax from 'sax';
import type { Loca as LocaType } from '../../editor/loca';

const filename = require.resolve('../../editor/loca');
const localRequire = createRequire(filename), isolated: any = {};
vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
  exports: isolated, require: (name: string) => name === '../../features/channel' ? { warn() {}, error() {} } : localRequire(name)
}, { filename });
const Loca: typeof LocaType = isolated.Loca;

suite('translation updates', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-loca-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function file(name: string, source: string) {
    const target = path.join(root, name);
    fs.writeFileSync(target, source);
    return target;
  }
  const patch = (selector: string, text: string) => `<ModOps><ModOp Type="replace" ${selector}><Text>${text}</Text></ModOp></ModOps>`;

  test('preserves translations from both XPath quote styles and GUID attributes', () => {
    const english = file('texts_english.xml', patch(`Path="/Texts/Text[GUID='123']"`, 'English'));
    for (const selector of [`Path='/Texts/Text[GUID="123"]'`, `Path="/Texts/Text[ GUID = '123' ]"`, `GUID="123" Path="/Text"`]) {
      const german = file('texts_german.xml', patch(selector, 'Deutsch'));
      const texts = Loca.readTextsFromFile(german);
      assert.strictEqual(texts['123']?.text, 'Deutsch');
      Loca.updateTexts(english, german, texts);
      assert.strictEqual(Loca.readTextsFromFile(german)['123'].text, 'Deutsch');
    }
  });

  test('update and import preserve valid XML attributes, entities, and game text', () => {
    const source = patch(`Path='/Texts/Text[GUID="123"]' Note="A &amp; B &lt; C"`, 'Fish &amp; Chips &lt;b&gt;bold&lt;/b&gt;');
    const english = file('texts_english.xml', source), german = path.join(root, 'texts_german.xml');
    const texts = Loca.readTextsFromFile(english);
    Loca.updateTexts(english, german, texts);
    sax.parser(true).write(fs.readFileSync(german, 'utf8')).close();
    const updated = new xmldoc.XmlDocument(fs.readFileSync(german, 'utf8'));
    assert.strictEqual(updated.childNamed('ModOp')!.attr.Path, '/Texts/Text[GUID="123"]');
    assert.strictEqual(updated.childNamed('ModOp')!.attr.Note, 'A & B < C');
    assert.strictEqual(Loca.readTextsFromFile(german)['123'].text, texts['123'].text);
    const translated = file('translated.xml', patch(`Path="/Texts/Text[GUID='123']"`, 'Deutsch &amp; mehr'));
    assert.strictEqual(Loca.importTexts(german, german, Loca.readTextsFromFile(translated)), 1);
    sax.parser(true).write(fs.readFileSync(german, 'utf8')).close();
    assert.strictEqual(Loca.readTextsFromFile(german)['123'].text, 'Deutsch &amp; mehr');
  });

  test('renames only Include file references and keeps include suffixes intact', () => {
    for (const suffix of ['.xml', '.include.xml']) {
      const english = file('texts_english' + suffix, '<ModOps><Include File="parts/texts_english.include.xml" /><Include File="texts_english.xml" /><Text><GUID>123</GUID><Text>texts_english</Text></Text></ModOps>');
      const german = path.join(root, 'texts_german' + suffix);
      Loca.updateTexts(english, german, {});
      const output = fs.readFileSync(german, 'utf8');
      assert.ok(output.includes('parts/texts_german.include.xml'));
      assert.ok(output.includes('File="texts_german.xml"'));
      assert.ok(output.includes('<Text>texts_english</Text>'));
      Loca.importTexts(german, german, {});
      assert.ok(!fs.readFileSync(german, 'utf8').includes('.include.include.'));
    }
  });
});
