/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as jsonc from 'jsonc-parser';
import { migrateSettings as migrate } from '../../languages/schemas';

const bundledSchema = 'file:///extensions/jakobharder.anno-modding-tools-2.5.0/languages/modinfo-schema.json';
const migrateSettings = (content: string, language: boolean, schema: boolean) => migrate(content, language, schema, bundledSchema);

suite('custom XML workspace migration', () => {
  const oldPattern = 'data/config/{engine,export,game,gui}/**/*.xml';
  const base = '**/data/base/config/{engine,export,game,gui}/**/*.xml';
  const classic = '**/data/config/{engine,export,game,gui}/**/*.xml';

  test('uses the installed schema for new associations', () => {
    const result = jsonc.parse(migrateSettings('{}', false, true));
    assert.deepStrictEqual(result['json.schemas'], [{ fileMatch: ['/modinfo.json', '/modinfo.jsonc'], url: bundledSchema }]);
  });

  test('migrates published and older installed schemas without changing custom schemas', () => {
    for (const url of [
      'https://raw.githubusercontent.com/anno-mods/vscode-anno/main/languages/modinfo-schema.json',
      'https://raw.githubusercontent.com/anno-mods/vscode-anno-modding-tools/main/languages/modinfo-schema.json',
      'file:///extensions/jakobharder.anno-modding-tools-2.4.6/languages/modinfo-schema.json'
    ]) {
      const original = JSON.stringify({ 'json.schemas': [
        { fileMatch: ['/modinfo.json'], url },
        { fileMatch: ['/other.json'], url: 'custom.json' }
      ] });
      const updated = migrateSettings(original, false, true), result = jsonc.parse(updated);
      assert.deepStrictEqual(result['json.schemas'], [
        { fileMatch: ['/modinfo.json', '/modinfo.jsonc'], url: bundledSchema },
        { fileMatch: ['/other.json'], url: 'custom.json' }
      ]);
      assert.strictEqual(migrateSettings(updated, false, true), updated);
      assert.strictEqual(migrateSettings(original, false, false), original);
    }
  });

  test('replaces both legacy XML schema URLs and preserves custom associations and JSON schemas', () => {
    const input = JSON.stringify({
      'files.associations': { 'special.xml': 'xml', [classic]: 'xml' },
      'xml.fileAssociations': [
        ...['vscode-anno', 'vscode-anno-modding-tools'].map(repo => ({ pattern: oldPattern,
          systemId: `https://raw.githubusercontent.com/anno-mods/${repo}/main/generated/assets.xsd` })),
        { pattern: 'custom.xml', systemId: 'custom.xsd' }
      ],
      'json.schemas': [{ fileMatch: ['/modinfo.json'], url: 'custom.json' }]
    });
    const migrated = migrateSettings(input, true, true);
    const result = jsonc.parse(migrated);
    assert.deepStrictEqual(result['xml.fileAssociations'], [{ pattern: 'custom.xml', systemId: 'custom.xsd' }]);
    assert.strictEqual(result['files.associations'][base], 'anno-xml');
    assert.strictEqual(result['files.associations'][classic], 'xml', 'honor explicit user XML mode');
    assert.strictEqual(result['files.associations']['**/*.include.xml'], 'anno-xml');
    assert.deepStrictEqual(result['json.schemas'], [{ fileMatch: ['/modinfo.json', '/modinfo.jsonc'], url: 'custom.json' }]);
    assert.strictEqual(migrateSettings(migrated, true, true), migrated, 'idempotent migration');
  });

  test('honors false settings, removes owned language assignments, and keeps comments', () => {
    const source = `{
      // Keep this explanation
      "files.associations": {"${base}": "anno-xml", "user.xml": "xml"},
      "editor.tabSize": 4,
    }`;
    const updated = migrateSettings(source, false, false);
    assert.ok(updated.includes('// Keep this explanation'));
    const result = jsonc.parse(updated);
    assert.deepStrictEqual(result['files.associations'], { 'user.xml': 'xml' });
    assert.strictEqual(result['json.schemas'], undefined);
    assert.strictEqual(result['editor.tabSize'], 4);
  });

  test('does not discard a user schema using another pattern', () => {
    const schema = { pattern: 'my.xml', systemId: 'https://raw.githubusercontent.com/anno-mods/vscode-anno/main/generated/assets.xsd' };
    const result = jsonc.parse(migrateSettings(JSON.stringify({ 'xml.fileAssociations': [schema] }), false, false));
    assert.deepStrictEqual(result['xml.fileAssociations'], [schema]);
  });

  test('removes the original assets/include schema association', () => {
    const source = JSON.stringify({ 'xml.fileAssociations': [{ pattern: '{assets*,*.include}.xml',
      systemId: 'https://raw.githubusercontent.com/anno-mods/vscode-anno/main/generated/assets.xsd' }] });
    assert.deepStrictEqual(jsonc.parse(migrateSettings(source, false, false))['xml.fileAssociations'], []);
  });

  test('preserves comments inside association objects and schema entries', () => {
    const source = `{
      "files.associations": {
        // User-specific XML handling
        "mine.xml": "xml"
      },
      "json.schemas": [{
        // My preferred modinfo schema
        "fileMatch": ["/modinfo.json"], "url": "custom.json"
      }]
    }`;
    const updated = migrateSettings(source, true, true);
    assert.ok(updated.includes('// User-specific XML handling'));
    assert.ok(updated.includes('// My preferred modinfo schema'));
    assert.strictEqual(jsonc.parse(updated)['files.associations']['mine.xml'], 'xml');
  });

  test('rejects malformed settings without rewriting them', () => {
    assert.throws(() => migrateSettings('{ broken', true, true), /invalid JSON/);
  });
});
