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
    let onAsyncRead: ((directory: string) => void) | undefined;
    const reads: string[] = [], asyncReads: string[] = [], warnings: string[] = [];
    const filesystem = { ...fs, readdirSync(directory: string, options: any) {
      reads.push(directory);
      if (blocked.has(directory)) { const error: any = new Error('permission denied'); error.code = 'EPERM'; throw error; }
      return fs.readdirSync(directory, options);
    }, promises: { ...fs.promises,
      // Keep case-sensitive mock keys consistent with sync realpath on Windows.
      async realpath(directory: string) { return fs.realpathSync(directory); },
      async readdir(directory: string, options: any) {
      asyncReads.push(directory);
      if (blocked.has(directory)) { const error: any = new Error('permission denied'); error.code = 'EPERM'; throw error; }
      const entries = await fs.promises.readdir(directory, options);
      onAsyncRead?.(directory);
      return entries;
    } } };
    const mocks = {
      fs: filesystem,
      '../utils/logger': { log() {}, warn(message: string) { warnings.push(message); } },
      '../anno': { ModInfo: { read(filename: string) {
        try {
          if (fs.statSync(filename).isDirectory()) { filename = path.join(filename, 'modinfo.json'); }
        } catch { return undefined; }
        if (!fs.existsSync(filename)) { return undefined; }
        const value = JSON.parse(fs.readFileSync(filename, 'utf8'));
        return { id: value.id, game: value.game, path: path.dirname(filename), version: { value: value.version,
          isGreaterThan: (other: any) => value.version > other.value,
          isEqualTo: (other: any) => value.version === other.value }, getAllDependencies: () => value.dependencies ?? [], getRequiredLoadAfter: () => value.ordered ?? value.dependencies ?? [] };
      } }, searchModPath: (filename: string) => filename }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, setImmediate, require: (name: string) => name in mocks ? mocks[name as keyof typeof mocks] : localRequire(name) });
    return { registry: exports.ModRegistry, blocked, reads, asyncReads, warnings,
      onAsyncRead: (callback: (directory: string) => void) => { onAsyncRead = callback; } };
  }

  function mod(relative: string, id: string, version = 1) {
    const directory = path.join(root, relative);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'modinfo.json'), JSON.stringify({ id, version }));
    return directory;
  }

  test('isolates versions and workspace priorities by game, including refresh and deletion', () => {
    const h = harness();
    const classic = mod('classic', 'shared', 9), roman = mod('roman', 'shared', 1);
    const write = (folder: string, game: number, version: number) => fs.writeFileSync(path.join(folder, 'modinfo.json'), JSON.stringify({ id: 'shared', game, version }));
    write(classic, 7, 9); write(roman, 8, 1);
    h.registry.use(root, true);
    assert.strictEqual(h.registry.getPath('shared', 7), classic);
    assert.strictEqual(h.registry.getPath('shared', 8), roman);
    assert.strictEqual(h.registry.get('shared'), undefined, 'an ambiguous unscoped lookup cannot pick the other game');
    write(classic, 8, 10);
    h.registry.refreshMod(classic);
    assert.strictEqual(h.registry.get('shared', 7), undefined, 'changing games retires the old game entry');
    assert.strictEqual(h.registry.getPath('shared', 8), classic);
    fs.unlinkSync(path.join(classic, 'modinfo.json'));
    h.registry.refreshMod(classic);
    assert.strictEqual(h.registry.getPath('shared', 8), roman);
  });

  test('resolves indirect dependencies in order, guards cycles, and reports missing same-game mods', () => {
    const h = harness();
    const make = (id: string, dependencies: string[], game = 8, ordered = dependencies) => {
      const folder = mod(`${game}/${id}`, id);
      fs.writeFileSync(path.join(folder, 'modinfo.json'), JSON.stringify({ id, version: 1, game, dependencies, ordered }));
      return folder;
    };
    make('own', ['middle', 'other', 'optional', 'wrong-game'], 8, ['middle', 'other']);
    make('middle', ['leaf']); make('other', ['leaf', 'missing']); make('leaf', ['own']);
    make('optional', []); make('wrong-game', [], 7);
    h.registry.use(root);
    const own = h.registry.get('own', 8);
    const all = h.registry.resolveDependencies(own);
    assert.deepStrictEqual(Array.from(all.mods, (mod: any) => mod.id), ['leaf', 'middle', 'other', 'optional']);
    assert.deepStrictEqual(Array.from(all.missing), ['missing', 'wrong-game']);
    const ordered = h.registry.resolveDependencies(own, true);
    assert.deepStrictEqual(Array.from(ordered.mods, (mod: any) => mod.id), ['leaf', 'middle', 'other']);
    assert.deepStrictEqual(Array.from(ordered.missing), ['missing']);
  });

  test('empty, whitespace, missing and filesystem-root folders never start scanning', () => {
    const h = harness();
    for (const folder of [undefined, '', '   ', path.parse(root).root, path.join(root, 'missing')]) {
      assert.doesNotThrow(() => h.registry.use(folder));
    }
    assert.deepStrictEqual(h.reads, []);
    assert.strictEqual(h.registry.getModFolder('', 'missing'), undefined);
  });

  test('background workspace scans yield, share discovery and exclude tooling/output copies', async () => {
    const h = harness();
    const source = mod('sources/own', 'own');
    for (const directory of ['node_modules', '.git', 'build', 'out', 'dist', '.rda-extraction', 'tmp']) {
      mod(`${directory}/copy`, 'own', 99);
    }
    let yielded = false;
    const tick = new Promise<void>(resolve => setImmediate(() => { yielded = true; resolve(); }));
    const first = h.registry.useAsync(root, true), second = h.registry.useAsync(root, true);
    assert.strictEqual(h.registry.get('own'), undefined, 'activation must return before discovery finishes');
    await Promise.all([first, second, tick]);
    assert.ok(yielded);
    assert.deepStrictEqual(h.reads, [], 'no synchronous directory traversal');
    assert.strictEqual(h.asyncReads.filter(directory => directory === root).length, 1);
    assert.strictEqual(h.registry.getPath('own'), source);
    assert.ok(h.asyncReads.every(directory => !directory.includes('node_modules')));
    // Explicitly selected roots are supported even when their name is excluded from broad discovery.
    await h.registry.useAsync(path.join(root, 'build'));
    assert.strictEqual(h.registry.get('own').version.value, 99);
  });

  test('background discovery isolates unreadable subfolders and retries', async () => {
    const h = harness(), blocked = mod('blocked/own', 'own');
    h.blocked.add(path.dirname(blocked));
    mod('available', 'available');
    await h.registry.useAsync(root);
    assert.ok(h.registry.get('available'));
    assert.strictEqual(h.registry.get('own'), undefined);
    h.blocked.clear();
    await h.registry.useAsync(root);
    assert.strictEqual(h.registry.getPath('own'), blocked);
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

  test('fresh local manifests update dependencies and game without a reload', () => {
    const h = harness(), own = mod('own', 'own');
    const filename = path.join(own, 'modinfo.json');
    fs.writeFileSync(filename, JSON.stringify({ id: 'own', version: 1, game: 7, dependencies: ['old'] }));
    h.registry.use(root);
    assert.deepStrictEqual(h.registry.findMod(own).getAllDependencies(), ['old']);
    fs.writeFileSync(filename, JSON.stringify({ id: 'own', version: 1, game: 8, dependencies: ['new'] }));
    h.registry.refreshMod(own);
    assert.deepStrictEqual(h.registry.findMod(own).getAllDependencies(), ['new']);
    assert.strictEqual(h.registry.findMod(own).game, 8);
    assert.deepStrictEqual(h.registry.get('own').getAllDependencies(), ['new']);
  });

  test('refresh preserves other copies and restores their version priority on deletion', () => {
    const h = harness(), old = mod('old', 'shared', 1), selected = mod('selected', 'shared', 2);
    h.registry.use(root);
    assert.strictEqual(h.registry.getPath('shared'), selected);
    fs.writeFileSync(path.join(old, 'modinfo.json'), JSON.stringify({ id: 'shared', version: 1, dependencies: ['changed'] }));
    h.registry.refreshMod(old);
    assert.strictEqual(h.registry.getPath('shared'), selected, 'editing an older copy cannot replace the selected version');
    assert.deepStrictEqual(h.registry.findMod(old).getAllDependencies(), ['changed'], 'open files still use their actual local manifest');
    assert.strictEqual(h.registry.getPath('shared'), selected);
    fs.unlinkSync(path.join(selected, 'modinfo.json'));
    h.registry.refreshMod(selected);
    assert.strictEqual(h.registry.getPath('shared'), old);
  });

  test('manifest ID changes and newly installed dependencies update scanned roots', () => {
    const h = harness(), own = mod('own', 'original');
    h.registry.use(root);
    fs.writeFileSync(path.join(own, 'modinfo.json'), JSON.stringify({ id: 'renamed', version: 1 }));
    h.registry.refreshMod(own);
    assert.strictEqual(h.registry.get('original'), undefined);
    assert.strictEqual(h.registry.getPath('renamed'), own);
    const added = mod('dependency', 'installed');
    h.registry.refreshMod(added);
    h.registry.use(root);
    assert.strictEqual(h.registry.getPath('installed'), added);
  });

  test('manifest edits, additions, ID changes and deletions preserve ancestor discovery caches', async () => {
    const h = harness(), own = mod('own', 'original');
    h.registry.use(root);
    await h.registry.useAsync(root);
    const reads = h.reads.length, asyncReads = h.asyncReads.length;
    const filename = path.join(own, 'modinfo.json');
    assert.strictEqual(h.registry.refreshMod(own), false, 'unchanged scan result');
    fs.writeFileSync(filename, JSON.stringify({ id: 'renamed', version: 2, dependencies: ['installed'] }));
    assert.strictEqual(h.registry.refreshMod(own), true);
    assert.strictEqual(h.registry.refreshMod(own), false, 'duplicate event');
    assert.strictEqual(h.registry.get('original'), undefined);
    assert.deepStrictEqual(h.registry.get('renamed').getAllDependencies(), ['installed']);
    const dependency = mod('new/dependency', 'installed');
    assert.strictEqual(h.registry.refreshMod(dependency), true);
    assert.strictEqual(h.registry.getPath('installed'), dependency);
    fs.unlinkSync(filename);
    assert.strictEqual(h.registry.refreshMod(own), true);
    assert.strictEqual(h.registry.refreshMod(own), false, 'duplicate deletion');
    assert.strictEqual(h.registry.get('renamed'), undefined);
    h.registry.use(root);
    await h.registry.useAsync(root);
    assert.strictEqual(h.reads.length, reads);
    assert.strictEqual(h.asyncReads.length, asyncReads);
  });

  test('a manifest event during background discovery keeps the root cached and the fresh candidate', async () => {
    const h = harness(), own = mod('own', 'original');
    h.onAsyncRead(directory => {
      if (directory !== root) { return; }
      fs.writeFileSync(path.join(own, 'modinfo.json'), JSON.stringify({ id: 'updated', version: 2 }));
      h.registry.refreshMod(own);
    });
    await h.registry.useAsync(root);
    assert.strictEqual(h.registry.get('original'), undefined);
    assert.strictEqual(h.registry.getPath('updated'), own);
    const reads = h.asyncReads.length;
    await h.registry.useAsync(root);
    assert.strictEqual(h.asyncReads.length, reads, 'event must not invalidate the completed scan');
  });

  for (const initiallyOpened of [false, true]) {
    test(`background discovery cannot consume a pending manifest change (${initiallyOpened ? 'open document' : 'previous scan'})`, async () => {
      const h = harness(), own = mod('workspace/own', 'own');
      if (initiallyOpened) { h.registry.findMod(own); }
      else { h.registry.use(path.join(root, 'workspace')); }
      fs.writeFileSync(path.join(own, 'modinfo.json'), JSON.stringify({ id: 'own', version: 2, dependencies: ['updated'] }));
      // A newly opened parent workspace discovers the edit before the debounced watcher fires.
      await h.registry.useAsync(root, true);
      assert.strictEqual(h.registry.get('own').version.value, 2);
      assert.strictEqual(h.registry.refreshMod(own), true, 'existing editor scopes still need invalidation');
      assert.strictEqual(h.registry.refreshMod(own), false, 'subsequent watcher duplicates are ignored');
    });
  }

  test('a newly created workspace copy keeps priority without rescanning', async () => {
    const h = harness();
    const installed = mod('installed/dependency', 'dependency');
    await h.registry.useAsync(path.dirname(installed));
    const workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace);
    await h.registry.useAsync(workspace, true);
    const reads = h.asyncReads.length;
    const source = mod('workspace/dependency', 'dependency');
    h.registry.refreshMod(source);
    assert.strictEqual(h.registry.getPath('dependency'), source);
    await h.registry.useAsync(workspace, true);
    assert.strictEqual(h.asyncReads.length, reads);
    fs.unlinkSync(path.join(source, 'modinfo.json'));
    h.registry.refreshMod(source);
    assert.strictEqual(h.registry.getPath('dependency'), installed);
  });
});
