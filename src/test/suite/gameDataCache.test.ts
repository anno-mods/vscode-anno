import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { maintainGameDataCache, touchGameFileCache } from '../../data/gameDataCache';

const day = 24 * 60 * 60 * 1000;
suite('game-data cache eviction', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-cache-eviction-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function write(relative: string) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'cached');
    return file;
  }
  function generation(id: number, source: string | undefined, age: number) {
    const directory = path.join(root, 'game-files', id.toString(16).padStart(24, '0'));
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'assets.xml'), 'cached');
    if (source) { fs.writeFileSync(path.join(directory, '.source.json'), JSON.stringify({ source: source.repeat(64) })); }
    const used = new Date(Date.now() - age);
    fs.utimesSync(directory, used, used);
    return directory;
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

  test('evicts superseded revisions after one day and unused caches after thirty days', async () => {
    const old = generation(1, 'a', 2 * day), current = generation(2, 'a', day / 2);
    const recent = generation(3, 'a', day / 3);
    const otherGame = generation(4, 'b', 2 * day), otherInstall = generation(5, 'c', 3 * day);
    const expired = generation(6, 'd', 31 * day), unknownExpired = generation(7, undefined, 31 * day);
    const unknownRecent = generation(8, undefined, 2 * day);
    const unrelated = write('game-files/manual-notes/readme.txt');
    await maintainGameDataCache(root);
    for (const directory of [old, expired, unknownExpired]) { assert.ok(!fs.existsSync(directory), directory); }
    for (const directory of [current, recent, otherGame, otherInstall, unknownRecent]) { assert.ok(fs.existsSync(directory), directory); }
    assert.ok(fs.existsSync(unrelated));
  });

  test('refreshing an old cache hit protects it and identifies its source', async () => {
    const old = generation(1, undefined, 31 * day);
    touchGameFileCache(old, 7, path.join(root, 'game'));
    const source = JSON.parse(fs.readFileSync(path.join(old, '.source.json'), 'utf8')).source;
    assert.match(source, /^[a-f0-9]{64}$/);
    await maintainGameDataCache(root);
    assert.ok(fs.existsSync(path.join(old, 'assets.xml')));
  });

  test('unreadable bookkeeping and missing storage do not prevent use', async () => {
    await maintainGameDataCache(path.join(root, 'missing'));
    touchGameFileCache(path.join(root, 'missing'), 7, root);
    const corrupt = generation(1, undefined, 2 * day);
    fs.writeFileSync(path.join(corrupt, '.source.json'), '{broken');
    await maintainGameDataCache(root);
    assert.ok(fs.existsSync(corrupt));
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
