import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writeRda } from '../rdaFixture';
import { anno1800Archives, findAnno1800File, readRdaDirectory } from '../../data/rdaIndex';

suite('RDA directory lookup', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno rda index ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  for (const legacy of [false, true]) {
    for (const flags of [0, 1, 3, 7]) {
      test(`reads ${legacy ? '2.0' : '2.2'} directories with flags ${flags}`, () => {
        const file = path.join(root, 'data33.rda');
        writeRda(file, ['data\\config\\gui\\texts_english.xml', 'data/example é.xml'], flags, legacy);
        assert.deepStrictEqual(readRdaDirectory(file), ['data/config/gui/texts_english.xml', 'data/example é.xml']);
      });
    }
  }

  test('uses numeric precedence and falls back per file across a partial archive selection', () => {
    writeRda(path.join(root, 'data0.rda'), ['assets.xml', 'texts_brazilian.xml']);
    writeRda(path.join(root, 'data9.rda'), ['assets.xml']);
    writeRda(path.join(root, 'data19.rda'), ['assets.xml', 'texts_portuguese.xml']);
    writeRda(path.join(root, 'data33.rda'), ['assets.xml', 'texts_english.xml']);
    assert.strictEqual(path.basename(findAnno1800File(root, 'assets.xml')!.archive), 'data33.rda');
    assert.strictEqual(path.basename(findAnno1800File(root, 'texts_portuguese.xml')!.archive), 'data19.rda');
    assert.strictEqual(path.basename(findAnno1800File(root, 'texts_brazilian.xml')!.archive), 'data0.rda');
    assert.strictEqual(findAnno1800File(root, 'missing.xml'), undefined);
  });

  test('accepts an installation root and matches stored separators and case', () => {
    writeRda(path.join(root, 'maindata/data33.rda'), ['Data\\Config\\Assets.xml']);
    assert.strictEqual(findAnno1800File(root, 'data/config/assets.xml')!.relativePath, 'Data/Config/Assets.xml');
    assert.strictEqual(anno1800Archives(root).length, 1);
  });

  test('refreshes directories after archives are changed, added or removed', () => {
    const old = path.join(root, 'data9.rda'), newer = path.join(root, 'data10.rda');
    writeRda(old, ['assets.xml']);
    assert.strictEqual(findAnno1800File(root, 'assets.xml')!.archive, old);
    writeRda(newer, ['assets.xml']);
    assert.strictEqual(findAnno1800File(root, 'assets.xml')!.archive, newer);
    writeRda(newer, ['texts.xml']);
    assert.strictEqual(findAnno1800File(root, 'assets.xml')!.archive, old);
    fs.unlinkSync(old);
    assert.strictEqual(findAnno1800File(root, 'assets.xml'), undefined);
  });

  test('reports unsupported and truncated archives rather than claiming a file is absent', () => {
    const file = path.join(root, 'data33.rda');
    fs.writeFileSync(file, 'not an archive');
    assert.throws(() => readRdaDirectory(file));
    writeRda(file, ['assets.xml']);
    fs.truncateSync(file, fs.statSync(file).size - 1);
    assert.throws(() => readRdaDirectory(file));
    fs.truncateSync(file, 792);
    assert.throws(() => readRdaDirectory(file), /beyond the archive/);
  });

  test('rejects cyclic block links', () => {
    const file = path.join(root, 'data33.rda');
    writeRda(file, ['assets.xml']);
    const buffer = fs.readFileSync(file), offset = Number(buffer.readBigUInt64LE(784));
    buffer.writeBigUInt64LE(BigInt(offset), offset + 24);
    fs.writeFileSync(file, buffer);
    assert.throws(() => readRdaDirectory(file), /Cyclic/);
  });
});
