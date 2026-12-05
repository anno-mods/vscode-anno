/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import { isScanExcluded, scanExcludeGlobs, scanExcludeIgnores, scanExcludePatterns } from '../../data/workspaceScan';

suite('workspace scan excludes', () => {
  test('splits semicolon-separated globs, trims entries and normalizes separators', () => {
    assert.deepStrictEqual(scanExcludePatterns(' data\\raw\\ ; ./perfumy; ; **/*.{png,dds}; folder with spaces; '),
      ['data/raw', 'perfumy', '**/*.{png,dds}', 'folder with spaces']);
    assert.deepStrictEqual(scanExcludePatterns('**/renders'), ['**/renders']);
    for (const setting of [undefined, null, '', ' ; ; ', ['data/raw'], { 'data/raw': true }]) {
      assert.deepStrictEqual(scanExcludePatterns(setting), [], JSON.stringify(setting));
    }
  });

  test('excludes a folder and everything below it', () => {
    assert.deepStrictEqual(scanExcludeGlobs(['data/raw']), ['data/raw', 'data/raw/**']);
    const patterns = ['data/raw', '**/renders'];
    assert.ok(isScanExcluded('data/raw', patterns));
    assert.ok(isScanExcluded('data\\raw\\1800\\data\\config\\export\\main\\asset\\assets.xml', patterns));
    assert.ok(isScanExcluded('mod/renders/a.png', patterns));
    assert.ok(isScanExcluded('renders/.cache/a.png', patterns));
    assert.ok(!isScanExcluded('mod/data/raw/assets.xml', patterns), 'relative patterns are anchored at the workspace folder');
    assert.ok(!isScanExcluded('data/rawfile.xml', patterns));
    assert.ok(!isScanExcluded('', patterns));
    assert.ok(!isScanExcluded('../data/raw/assets.xml', patterns));
    assert.ok(!isScanExcluded('D:\\data\\raw\\assets.xml', patterns));
  });

  for (const folder of ['!archive', '#archive']) {
    test(`treats ${folder} as a literal excluded folder`, () => {
      assert.ok(isScanExcluded(folder, [folder]));
      assert.ok(isScanExcluded(`${folder}/assets.xml`, [folder]));
      assert.ok(!isScanExcluded('mod/data/assets.xml', [folder]));
      assert.deepStrictEqual(scanExcludeIgnores('', [folder]), [folder, `${folder}/**`]);
    });

    test(`rebases patterns beneath the literal ${folder} prefix`, () => {
      const patterns = [`${folder}/cache`];
      const ignores = scanExcludeIgnores(folder, patterns);
      assert.ok(isScanExcluded('cache/assets.xml', ignores));
      assert.ok(!isScanExcluded('data/assets.xml', ignores));
      assert.deepStrictEqual(scanExcludeIgnores('other', patterns), []);
    });
  }

  test('translates patterns to ignores below a scan root', () => {
    const patterns = ['data/raw', 'mods/big/cache', '**/renders'];
    assert.deepStrictEqual(scanExcludeIgnores('', patterns),
      ['data/raw', 'data/raw/**', 'mods/big/cache', 'mods/big/cache/**', '**/renders', '**/renders/**']);
    assert.deepStrictEqual(scanExcludeIgnores('mods\\big', patterns), ['cache', 'cache/**', '**/renders', '**/renders/**']);
    assert.deepStrictEqual(scanExcludeIgnores('data/raw/mod', patterns), ['**/renders', '**/renders/**'],
      'a root inside an excluded folder is still scanned');
    assert.deepStrictEqual(scanExcludeIgnores('../elsewhere', patterns), []);
  });
  test('rebases wildcard and brace prefixes while retaining recursive matches', () => {
    for (const pattern of ['mods/*/cache', '**/mods/*/cache', '{mods,addons}/*/cache', 'mods/**/cache']) {
      const ignores = scanExcludeIgnores('mods/example', [pattern]);
      assert.ok(isScanExcluded('cache/assets.xml', ignores), pattern);
      assert.ok(!isScanExcluded('data/assets.xml', ignores), pattern);
    }
    const recursive = scanExcludeIgnores('mods/example', ['**/mods/*/cache']);
    assert.ok(isScanExcluded('nested/mods/other/cache/assets.xml', recursive));
    assert.deepStrictEqual(scanExcludeIgnores('mods/example', ['mods/*']), []);
    assert.deepStrictEqual(scanExcludeIgnores('mods/example', ['mods/**']), []);
  });

});
