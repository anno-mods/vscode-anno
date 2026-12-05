/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import { isScanExcluded, scanExcludeGlobs, scanExcludeIgnores, scanExcludePatterns } from '../../data/workspaceScan';

suite('workspace scan excludes', () => {
  test('reads enabled entries and normalizes separators', () => {
    assert.deepStrictEqual(scanExcludePatterns({ 'data\\raw\\': true, './perfumy': true, 'off': false, '  ': true, 'when': { when: 'x' } }),
      ['data/raw', 'perfumy']);
    for (const setting of [undefined, null, 'data/raw', ['data/raw']]) {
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

  test('translates patterns to ignores below a scan root', () => {
    const patterns = ['data/raw', 'mods/big/cache', '**/renders'];
    assert.deepStrictEqual(scanExcludeIgnores('', patterns),
      ['data/raw', 'data/raw/**', 'mods/big/cache', 'mods/big/cache/**', '**/renders', '**/renders/**']);
    assert.deepStrictEqual(scanExcludeIgnores('mods\\big', patterns), ['cache', 'cache/**', '**/renders', '**/renders/**']);
    assert.deepStrictEqual(scanExcludeIgnores('data/raw/mod', patterns), ['**/renders', '**/renders/**'],
      'a root inside an excluded folder is still scanned');
    assert.deepStrictEqual(scanExcludeIgnores('../elsewhere', patterns), []);
  });
});
