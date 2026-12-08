/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nativeGameDataAvailable } from '../../tools/nativeGameData';
import { writeRda } from '../rdaFixture';
import { validateRdaPatch } from '../rdaValidation';

suite('live validation from 1800 archives', () => {
  const external = path.resolve(__dirname, '../../../external');
  const available = nativeGameDataAvailable(external, 7);
  const assets = 'data/config/export/main/asset/assets.xml';
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno rda validation ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function archives() {
    const archives = path.join(root, 'archives');
    writeRda(path.join(archives, 'data19.rda'), {
      [assets]: '<AssetList><Current/></AssetList>', 'data/config/gui/texts_portuguese.xml': '<TextExport><Texts/></TextExport>'
    }, 3);
    writeRda(path.join(archives, 'data33.rda'), { [assets]: '<AssetList><Latest/></AssetList>' }, 7);
    return archives;
  }

  (available ? test : test.skip)('validates patches using the latest assets and an older language archive', async () => {
    const folder = archives();
    const valid = '<ModOps>\n<ModOp Type="add" Path="/AssetList/Latest"><Valid/></ModOp>\n</ModOps>';
    const assetDiagnostics = await validateRdaPatch(folder, root, assets, valid);
    assert.strictEqual(assetDiagnostics.length, 0, JSON.stringify(assetDiagnostics));
    const text = '<ModOps>\n<ModOp Type="add" Path="/TextExport/Texts"><Text/></ModOp>\n</ModOps>';
    const textDiagnostics = await validateRdaPatch(folder, root, 'data/config/gui/texts_portuguese.xml', text);
    assert.strictEqual(textDiagnostics.length, 0, JSON.stringify(textDiagnostics));
  });

  (available ? test : test.skip)('publishes actual annomod warnings from an archive-backed target', async () => {
    const folder = archives();
    const invalid = '<ModOps>\n<ModOp Type="remove" Path="/AssetList/Absent"/>\n</ModOps>';
    const diagnostics = await validateRdaPatch(folder, root, assets, invalid);
    assert.ok(diagnostics.some(d => d.message.startsWith('No matching node')), JSON.stringify(diagnostics));
  });

  (available ? test : test.skip)('reports an unavailable target in a partial archive selection clearly', async () => {
    const folder = archives();
    const diagnostics = await validateRdaPatch(folder, root, 'data/config/gui/texts_missing.xml', '<?xml version="1.0"?>\n\n<ModOps/>');
    assert.strictEqual(diagnostics.length, 1);
    assert.ok(diagnostics[0].message.startsWith('Patch target not found.'));
    assert.strictEqual(diagnostics[0].code, 'anno.1800.gamePath');
    assert.strictEqual(diagnostics[0].range.start.line, 2);
    assert.strictEqual(diagnostics[0].range.start.character, 0);
    assert.strictEqual(diagnostics[0].range.end.line, 2);
    assert.strictEqual(diagnostics[0].range.end.character, 9);
  });
});
