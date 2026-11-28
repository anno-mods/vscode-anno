/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('mod registry activation safety', () => {
  let root: string;
  setup(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anno-mod-registry-'))); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  function harness() {
    const filename = require.resolve('../../data/modRegistry');
    const localRequire = createRequire(filename);
    const blocked = new Set<string>();
    const reads: string[] = [], warnings: string[] = [];
    const filesystem = { ...fs, readdirSync(directory: string, options: any) {
      reads.push(directory);
      if (blocked.has(directory)) { const error: any = new Error('permission denied'); error.code = 'EPERM'; throw error; }
      return fs.readdirSync(directory, options);
    } };
    const mocks = {
      fs: filesystem,
      '../utils/logger': { log() {}, warn(message: string) { warnings.push(message); } },
      '../anno': { ModInfo: { read(filename: string) {
        const value = JSON.parse(fs.readFileSync(filename, 'utf8'));
        return { id: value.id, path: path.dirname(filename), version: { value: value.version,
          isGreaterThan: (other: any) => value.version > other.value,
          isEqualTo: (other: any) => value.version === other.value }, getAllDependencies: () => value.dependencies ?? [] };
      } }, searchModPath: (filename: string) => filename }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require: (name: string) => name in mocks ? mocks[name as keyof typeof mocks] : localRequire(name) });
    return { registry: exports.ModRegistry, blocked, reads, warnings };
  }

  function mod(relative: string, id: string, version = 1) {
    const directory = path.join(root, relative);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'modinfo.json'), JSON.stringify({ id, version }));
    return directory;
  }

  test('empty, whitespace, missing and filesystem-root folders never start scanning', () => {
    const h = harness();
    for (const folder of [undefined, '', '   ', path.parse(root).root, path.join(root, 'missing')]) {
      assert.doesNotThrow(() => h.registry.use(folder));
    }
    assert.deepStrictEqual(h.reads, []);
    assert.strictEqual(h.registry.getModFolder('', 'missing'), undefined);
  });

  test('isolates unreadable subfolders and retries after access is restored', () => {
    const h = harness();
    const blocked = mod('a-blocked/mod', 'blocked');
    const valid = mod('z-valid', 'valid');
    h.blocked.add(path.dirname(blocked));
    assert.doesNotThrow(() => h.registry.use(root));
    assert.strictEqual(h.registry.getPath('valid'), valid);
    assert.strictEqual(h.registry.get('blocked'), undefined);
    assert.strictEqual(h.warnings.length, 1);
    h.blocked.clear();
    h.registry.use(root);
    assert.strictEqual(h.registry.getPath('blocked'), blocked);
  });

  test('an unreadable scan root does not abort activation or poison retry', () => {
    const h = harness();
    mod('mod', 'available');
    h.blocked.add(root);
    assert.doesNotThrow(() => h.registry.use(root));
    h.blocked.clear();
    h.registry.use(root);
    assert.ok(h.registry.get('available'));
  });

  test('preserves scan depth and dependency version/priority selection', () => {
    const h = harness();
    const first = mod('first/dependency', 'dependency', 1);
    const same = mod('second/dependency', 'dependency', 1);
    const newer = mod('third/dependency', 'dependency', 2);
    mod('first/a/b', 'depth-three');
    mod('first/a/b/c/d', 'too-deep');
    h.registry.use(path.join(root, 'first'));
    assert.strictEqual(h.registry.getPath('dependency'), first);
    assert.ok(h.registry.get('depth-three'));
    assert.strictEqual(h.registry.get('too-deep'), undefined);
    h.registry.use(path.join(root, 'second'), true);
    assert.strictEqual(h.registry.getPath('dependency'), same);
    h.registry.use(path.join(root, 'third'));
    assert.strictEqual(h.registry.getPath('dependency'), newer);
  });

  test('normalizes aliases and refuses aliases of the filesystem root', () => {
    const h = harness();
    mod('mod', 'one');
    h.registry.use(root);
    const reads = h.reads.length;
    h.registry.use(path.join(root, '.'));
    assert.strictEqual(h.reads.length, reads);
    if (process.platform === 'win32') { return; } // Creating symlinks may require elevation.
    const alias = path.join(root, 'system-root');
    fs.symlinkSync(path.parse(root).root, alias, 'dir');
    h.registry.use(alias);
    assert.strictEqual(h.reads.length, reads);
  });

  test('a broken symlink does not hide later valid sibling mods', function () {
    if (process.platform === 'win32') { this.skip(); }
    const h = harness();
    fs.symlinkSync(path.join(root, 'missing-target'), path.join(root, 'a-broken'), 'dir');
    const valid = mod('z-valid', 'valid');
    assert.doesNotThrow(() => h.registry.use(root));
    assert.strictEqual(h.registry.getPath('valid'), valid);
    assert.strictEqual(h.warnings.length, 1);
  });
});
