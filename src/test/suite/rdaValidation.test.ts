import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runToolSync, toolAvailable } from '../../tools/runtime';
import { validateRdaPatch } from '../rdaValidation';

suite('live validation from 1800 archives', () => {
  const external = path.resolve(__dirname, '../../../external');
  const available = toolAvailable(external, 'rda') && toolAvailable(external, 'xmltest1800');
  const assets = 'data/config/export/main/asset/assets.xml';
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno rda validation ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function archives() {
    const input = path.join(root, 'input'), archives = path.join(root, 'archives');
    fs.mkdirSync(path.join(input, path.dirname(assets)), { recursive: true });
    fs.mkdirSync(path.join(input, 'data/config/gui'), { recursive: true });
    fs.mkdirSync(archives);
    fs.writeFileSync(path.join(input, assets), '<AssetList><Current/></AssetList>');
    fs.writeFileSync(path.join(input, 'data/config/gui/texts_portuguese.xml'), '<TextExport><Texts/></TextExport>');
    runToolSync(external, 'rda', ['pack', '-v', '2', '-f', 'data', '-r', '-y', '-o', path.join(archives, 'data19.rda'), '-n'], { cwd: input });
    fs.writeFileSync(path.join(input, assets), '<AssetList><Latest/></AssetList>');
    fs.unlinkSync(path.join(input, 'data/config/gui/texts_portuguese.xml'));
    runToolSync(external, 'rda', ['pack', '-v', '2', '-f', 'data', '-r', '-y', '-o', path.join(archives, 'data33.rda'), '-n'], { cwd: input });
    return archives;
  }

  (available ? test : test.skip)('validates patches using the latest assets and an older language archive', () => {
    const folder = archives();
    const valid = '<ModOps>\n<ModOp Type="add" Path="/AssetList/Latest"><Valid/></ModOp>\n</ModOps>';
    const assetDiagnostics = validateRdaPatch(folder, root, assets, valid);
    assert.strictEqual(assetDiagnostics.length, 0, JSON.stringify(assetDiagnostics));
    const text = '<ModOps>\n<ModOp Type="add" Path="/TextExport/Texts"><Text/></ModOp>\n</ModOps>';
    const textDiagnostics = validateRdaPatch(folder, root, 'data/config/gui/texts_portuguese.xml', text);
    assert.strictEqual(textDiagnostics.length, 0, JSON.stringify(textDiagnostics));
  });

  (available ? test : test.skip)('publishes actual xmltest warnings from an archive-backed target', () => {
    const folder = archives();
    const invalid = '<ModOps>\n<ModOp Type="remove" Path="/AssetList/Absent"/>\n</ModOps>';
    const diagnostics = validateRdaPatch(folder, root, assets, invalid);
    assert.ok(diagnostics.some(d => d.message.startsWith('No matching node')), JSON.stringify(diagnostics));
  });

  (available ? test : test.skip)('reports an unavailable target in a partial archive selection clearly', () => {
    const folder = archives();
    const diagnostics = validateRdaPatch(folder, root, 'data/config/gui/texts_missing.xml', '<ModOps/>');
    assert.strictEqual(diagnostics.length, 1);
    assert.ok(diagnostics[0].message.startsWith('Patch target not found.'));
    assert.strictEqual(diagnostics[0].code, 'anno.rdaFolder');
  });
});
