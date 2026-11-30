import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeRda } from '../rdaFixture';
import { anno1800Archives, archiveSignature } from '../../data/rdaIndex';

suite('game archive discovery', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno archives ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  test('discovers direct archives in numeric update order without inspecting content', () => {
    for (const name of ['data10.rda', 'data2.rda', 'data0.RDA', 'custom.rda']) { fs.writeFileSync(path.join(root, name), 'header not needed for discovery'); }
    fs.writeFileSync(path.join(root, 'ignore.txt'), 'ignore'); fs.mkdirSync(path.join(root, 'directory.rda'));
    assert.deepStrictEqual(anno1800Archives(root).map(file => path.basename(file)), ['custom.rda', 'data0.RDA', 'data2.rda', 'data10.rda']);
  });
  test('supports installation roots and explicit archive files', () => {
    const file = path.join(root, 'maindata/config.rda'); writeRda(file, ['example.txt']);
    assert.deepStrictEqual(anno1800Archives(root), [file]);
    assert.deepStrictEqual(anno1800Archives(file), [file]);
    assert.deepStrictEqual(anno1800Archives(path.join(root, 'missing')), []);
    fs.writeFileSync(path.join(root, 'plain.txt'), 'plain');
    assert.deepStrictEqual(anno1800Archives(path.join(root, 'plain.txt')), []);
  });
  test('includes arbitrary and unrelated archive changes in source revisions', () => {
    const file = path.join(root, 'custom.rda'); writeRda(file, ['data/base/config/export/assets.xml']);
    const before = archiveSignature(file);
    writeRda(file, ['data/base/config/export/assets.xml', 'more.txt']);
    assert.notStrictEqual(archiveSignature(file), before);
    const extra = path.join(root, 'unrelated.rda'); writeRda(extra, ['other.txt']);
    assert.strictEqual(anno1800Archives(root).length, 2);
    fs.unlinkSync(file); assert.deepStrictEqual(anno1800Archives(root), [extra]);
  });
});
