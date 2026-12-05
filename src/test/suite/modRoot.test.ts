import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import * as anno from '../../anno';

// The module object itself, so `existsSync` can be counted where `anno` calls it.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fs: typeof import('fs') = require('fs');

suite('findModRoot', () => {
  let root: string;

  setup(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anno-mod-root-'))); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  const write = (file: string) => {
    const fsPath = path.join(root, file);
    fs.mkdirSync(path.dirname(fsPath), { recursive: true });
    fs.writeFileSync(fsPath, '{}');
    return fsPath;
  };

  function countExists<T>(run: () => T): { result: T; calls: number } {
    const writable = fs as { existsSync: typeof fs.existsSync };
    const original = writable.existsSync;
    let calls = 0;
    writable.existsSync = ((file: import('fs').PathLike) => { calls++; return original(file); }) as typeof fs.existsSync;
    try {
      return { result: run(), calls };
    }
    finally {
      writable.existsSync = original;
    }
  }

  test('finds the nearest mod and gives the same answers with a cache', () => {
    write('modinfo.json');
    write('sub/modinfo.json');
    const files = {
      [write('data/a/b/deep.xml')]: root,
      [write('data/a/near.xml')]: root,
      [write('sub/data/nested.xml')]: path.join(root, 'sub'),
      [path.join(root, 'data/a')]: root
    };
    const cache: anno.ModRootCache = new Map();
    for (const [file, expected] of Object.entries(files)) {
      assert.strictEqual(anno.findModRoot(file), expected, file);
      assert.strictEqual(anno.findModRoot(file, cache), expected, `${file} (cached)`);
    }
    const missing = path.join(root, 'missing.xml');
    assert.strictEqual(anno.findModRoot(missing, cache), missing);
  });

  test('files of one folder share one search', () => {
    write('modinfo.json');
    const files = Array.from({ length: 20 }, (_, i) => write(`data/a/b/file${i}.xml`));
    const single = countExists(() => anno.findModRoot(files[0])).calls;
    const cache: anno.ModRootCache = new Map();
    const shared = countExists(() => files.map(file => anno.findModRoot(file, cache)));
    assert.ok(shared.result.every(found => found === root));
    assert.strictEqual(shared.calls, single);
  });

  test('stops at the top of the drive when there is no mod', () => {
    const file = write('loose/folder/file.txt');
    const levels = path.dirname(file).split(/[\\/]+/).filter(Boolean).length + 1;
    const cache: anno.ModRootCache = new Map();
    const first = countExists(() => anno.findModRoot(file, cache));
    assert.strictEqual(first.result, path.dirname(file));
    assert.ok(first.calls <= 5 * levels, `${first.calls} checks for ${levels} levels`);
    assert.strictEqual(countExists(() => anno.findModRoot(write('loose/other.txt'), cache)).calls, 0);
  });
});
