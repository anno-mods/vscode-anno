import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { maintainGameDataCache } from '../../data/gameDataCache';

suite('game-data cache maintenance', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-cache-eviction-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function write(relative: string) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'cached');
    return file;
  }
  test('removes retired layouts while preserving current indexes, template views and unrelated files', async () => {
    const retired = ['rda7/old/assets.xml', 'rda8/old/assets.xml', 'symbols/old.json', `asset-metadata/${'a'.repeat(64)}.json`].map(write);
    const current = [`asset-metadata/template-views/${'a'.repeat(64)}.json`, `native-game-data/${'b'.repeat(64)}.json`,
      'asset-metadata/notes.json', 'guid-ranges/guidranges-117.json', 'notes.txt'].map(write);
    await maintainGameDataCache(root);
    for (const file of retired) { assert.ok(!fs.existsSync(file), file); }
    for (const file of current) { assert.ok(fs.existsSync(file), file); }
    await maintainGameDataCache(root); // Repeated passes are harmless.
  });

  test('removes raw game-file generations immediately while preserving unrelated entries', async () => {
    const retired = [1, 2].map(id => write(`game-files/${id.toString(16).padStart(24, '0')}/data/assets.xml`));
    const unrelated = write('game-files/manual-notes/readme.txt');
    await maintainGameDataCache(root);
    for (const file of retired) { assert.ok(!fs.existsSync(file), file); }
    assert.ok(fs.existsSync(unrelated));
    await maintainGameDataCache(path.join(root, 'missing'));
  });

  test('does not traverse symbolic links used as cache-layout roots', async function () {
    if (process.platform === 'win32') { this.skip(); }
    const outside = path.join(root, 'outside');
    const kept = path.join(outside, 'a'.repeat(64) + '.json');
    fs.mkdirSync(outside); fs.writeFileSync(kept, 'keep');
    fs.symlinkSync(outside, path.join(root, 'asset-metadata'), 'dir');
    fs.symlinkSync(outside, path.join(root, 'game-files'), 'dir');
    await maintainGameDataCache(root);
    assert.strictEqual(fs.readFileSync(kept, 'utf8'), 'keep');
  });

  test('does not traverse symbolic links in game-file generations', async function () {
    if (process.platform === 'win32') { this.skip(); }
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.xml'), 'keep');
    fs.mkdirSync(path.join(root, 'game-files'));
    fs.symlinkSync(outside, path.join(root, 'game-files', 'a'.repeat(24)), 'dir');
    await maintainGameDataCache(root);
    assert.strictEqual(fs.readFileSync(path.join(outside, 'keep.xml'), 'utf8'), 'keep');
  });
});
