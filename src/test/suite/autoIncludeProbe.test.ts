import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { mayHaveAutoInclude } from '../../data/autoIncludeProbe';

suite('streamed auto-include discovery', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-include-probe-')); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  test('finds case-insensitive markers split across read chunks and late in a file', async () => {
    const file = path.join(root, 'assets.xml');
    for (const padding of [65530, 65536 * 3 + 17]) {
      fs.writeFileSync(file, ' '.repeat(padding) + '<!-- AuTo InClUdE: *.xml -->');
      assert.strictEqual(await mayHaveAutoInclude(file), true);
    }
  });

  test('files without markers yield while streaming and need no full text buffer', async () => {
    const file = path.join(root, 'assets.xml');
    fs.writeFileSync(file, '<AssetList>' + ' '.repeat(4 * 1024 * 1024) + '</AssetList>');
    let ticked = false;
    const tick = new Promise<void>(resolve => setImmediate(() => { ticked = true; resolve(); }));
    assert.strictEqual(await mayHaveAutoInclude(file), false);
    assert.ok(ticked);
    await tick;
  });
});
