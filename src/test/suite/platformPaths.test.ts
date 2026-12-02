import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GameVersion } from '../../anno/gameVersion';
import { isAnno117ArchivePath, isAnno117Installation, isExtractedAnno117Path, patchPathWarning } from '../../anno/paths';

suite('portable game paths', () => {
  for (const [version, assets, texts] of [
    [GameVersion.Anno5, 'data/config/game', 'data/config/gui'],
    [GameVersion.Anno7, 'data/config/export/main/asset', 'data/config/gui'],
    [GameVersion.Anno8, 'data/base/config/export', 'data/base/config/gui']
  ] as const) {
    for (const separator of ['/', '\\']) {
      test(`accepts correct Anno ${version} paths using ${separator}`, () => {
        for (const file of [assets + '/assets.xml', texts + '/texts_english.xml']) {
          assert.strictEqual(patchPathWarning(('/mods/example/' + file).replace(/\//g, separator), version), undefined);
        }
      });
    }
    test(`rejects misplaced Anno ${version} patch roots and leaves fragments alone`, () => {
      assert.ok(patchPathWarning('/mods/example/assets.xml', version));
      assert.ok(patchPathWarning('/mods/example/texts_english.xml', version));
      assert.strictEqual(patchPathWarning('/mods/example/assets_part.xml', version), undefined);
    });
  }

  test('detects installations and extracted data with native directory separators', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-game-path-'));
    try {
      fs.mkdirSync(path.join(root, 'Bin', 'Win64'), { recursive: true });
      fs.mkdirSync(path.join(root, 'maindata'));
      fs.writeFileSync(path.join(root, 'maindata', 'config.rda'), '');
      assert.strictEqual(isAnno117ArchivePath(root), true);
      assert.strictEqual(isAnno117Installation(root), false);
      fs.writeFileSync(path.join(root, 'Bin', 'Win64', 'Anno117.exe'), '');
      assert.strictEqual(isAnno117Installation(root), true);
      assert.strictEqual(isExtractedAnno117Path(root), false);
      fs.mkdirSync(path.join(root, 'data/base/config/export'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data/base/config/export/assets.xml'), '<Assets/>');
      assert.strictEqual(isExtractedAnno117Path(root), true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
