/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';

suite('native build bridge', () => {
  function fixture(platform = 'linux', capabilities: object = { tool: 'annomod', buildVersion: 1, commands: ['build'] }) {
    const calls: { file: string; args: string[]; options: any }[] = [];
    const messages = { log: [] as string[], error: [] as string[], warn: [] as string[] };
    const logger = { log: (s: string) => messages.log.push(s), error: (s: string) => messages.error.push(s), warn: (s: string) => messages.warn.push(s) };
    const child: any = new EventEmitter();
    child.pid = 42; child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => child.emit('close', null, 'SIGTERM');
    const kills: any[] = [];
    const directories: string[] = [];
    let probe: () => Promise<string> = async () => JSON.stringify(capabilities);
    let spawned: () => void = () => {
      child.stdout.write(Buffer.from('first\npartial'));
      child.stderr.write(Buffer.from('diagnostic\n'));
      child.emit('close', 0, null);
    };
    const filename = path.resolve(__dirname, '../../tools/build.js');
    const nativeRequire = createRequire(filename), exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, console, Buffer,
      process: { platform, kill(pid: number, signal: string) { kills.push([pid, signal]); child.kill(); } },
      require(name: string) {
        if (name === './runtime') {
          return { runTool: () => probe(), resolveTool: () => ({ file: '/tools/annomod', args: [] }) };
        }
        if (name === 'fs') {
          return { ...fs, mkdtempSync(prefix: string) { const directory = fs.mkdtempSync(prefix); directories.push(directory); return directory; } };
        }
        if (name === 'child_process') {
          return { spawn(file: string, args: string[], options: any) {
            calls.push({ file, args: Array.from(args), options });
            if (file === 'taskkill') { kills.push(Array.from(args)); child.kill(); return new EventEmitter(); }
            setImmediate(() => spawned()); return child;
          } };
        }
        return nativeRequire(name);
      }
    }, { filename });
    return { module: exports, calls, messages, logger, child, kills, directories, failProbe(error: Error) { probe = () => Promise.reject(error); }, onSpawn(callback: () => void) { spawned = callback; } };
  }

  test('forwards literal paths/options and streams stdout/stderr including trailing lines', async () => {
    const f = fixture();
    assert.strictEqual(await f.module.buildMods('/tools', ['mod folder/modinfo.json', 'mods/**/modinfo.json'], {
      output: '/game/mods with spaces', annoRda: '/extracted/data', refreshAssets: true
    }, f.logger), true);
    assert.deepStrictEqual([f.calls[0].args[0], ...f.calls[0].args.slice(3)], ['build', 'mod folder/modinfo.json', 'mods/**/modinfo.json', '--output', '/game/mods with spaces', '--anno-rda', '/extracted/data', '--refresh-assets']);
    assert.strictEqual(f.calls[0].options.shell, undefined);
    assert.strictEqual(f.calls[0].args[1], '--cancel-file');
    assert.strictEqual(f.calls[0].options.detached, true);
    assert.ok(f.directories.every(directory => !fs.existsSync(directory)));
    assert.deepStrictEqual(f.messages.log, ['first', 'partial']);
    assert.deepStrictEqual(f.messages.error, ['diagnostic']);
  });

  test('the private cancellation option precedes raw CLI literal-path delimiters', async () => {
    const f = fixture();
    assert.strictEqual(await f.module.runNativeBuild('/tools', ['--', '-literal-mod/modinfo.json'], f.logger), true);
    assert.strictEqual(f.calls[0].args[0], 'build');
    assert.strictEqual(f.calls[0].args[1], '--cancel-file');
    assert.deepStrictEqual(f.calls[0].args.slice(3), ['--', '-literal-mod/modinfo.json']);
  });

  test('does not pass an empty game source', async () => {
    const f = fixture();
    assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out', annoRda: '' }, f.logger), true);
    assert.ok(!f.calls[0].args.includes('--anno-rda'));
  });

  test('rejects old native builds before spawning or writing anything', async () => {
    const f = fixture('linux', { tool: 'annomod', commands: ['patch'] });
    assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out' }, f.logger), false);
    assert.deepStrictEqual(f.calls, []);
    assert.ok(f.messages.error[0].includes('buildVersion: 1'));
  });

  test('reports a nonzero native exit', async () => {
    const f = fixture();
    f.onSpawn(() => f.child.emit('close', 9, null));
    assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out' }, f.logger), false);
    assert.ok(f.messages.error.some(line => line.includes('exit 9')));
  });

  for (const platform of ['linux', 'darwin', 'win32']) {
    test(`${platform}: cooperative cancellation lets native clean staging without killing the parent`, async () => {
      const f = fixture(platform);
      let callback: () => void = () => {};
      let cancelled = false, disposed = false;
      const token = { get isCancellationRequested() { return cancelled; }, onCancellationRequested(listener: () => void) {
        callback = listener; return { dispose() { disposed = true; } };
      } };
      f.onSpawn(() => {
        const marker = f.calls[0].args[f.calls[0].args.indexOf('--cancel-file') + 1];
        assert.ok(!fs.existsSync(marker));
        cancelled = true; callback();
        assert.strictEqual(fs.readFileSync(marker, 'utf8'), 'cancel\n');
        assert.deepStrictEqual(f.kills, []);
        f.child.emit('close', 1, null);
      });
      assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out', cancellation: token }, f.logger), false);
      assert.strictEqual(disposed, true);
      assert.ok(f.messages.warn.includes('Build cancelled.'));
      assert.deepStrictEqual(f.kills, []);
      assert.strictEqual(f.calls.length, 1);
      assert.strictEqual(f.calls[0].options.detached, true);
      assert.ok(f.directories.every(directory => !fs.existsSync(directory)));
    });
  }

  test('pre-cancelled requests do not start a build', async () => {
    const f = fixture();
    const token = { isCancellationRequested: true, onCancellationRequested() { return { dispose() {} }; } };
    assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out', cancellation: token }, f.logger), false);
    assert.deepStrictEqual(f.calls, []);
    assert.deepStrictEqual(f.directories, []);
  });

  test('a completed commit wins a late cancellation and returns success', async () => {
    const f = fixture();
    let callback: () => void = () => {};
    let cancelled = false;
    const token = { get isCancellationRequested() { return cancelled; }, onCancellationRequested(listener: () => void) {
      callback = listener; return { dispose() {} };
    } };
    f.onSpawn(() => { cancelled = true; callback(); f.child.emit('close', 0, null); });
    assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out', cancellation: token }, f.logger), true);
    assert.ok(f.messages.log.includes('Build finished before cancellation.'));
    assert.deepStrictEqual(f.messages.warn, []);
    assert.deepStrictEqual(f.kills, []);
    assert.ok(f.directories.every(directory => !fs.existsSync(directory)));
  });

  test('capability probe failures do not create cancellation directories', async () => {
    const f = fixture();
    f.failProbe(new Error('capability probe failed'));
    assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out' }, f.logger), false);
    assert.deepStrictEqual(f.directories, []);
    assert.deepStrictEqual(f.calls, []);
  });

  test('launch errors clean cancellation directories', async () => {
    const f = fixture();
    f.onSpawn(() => f.child.emit('error', new Error('launch failed')));
    assert.strictEqual(await f.module.buildMods('/tools', ['modinfo.json'], { output: 'out' }, f.logger), false);
    assert.ok(f.messages.error.some(line => line.includes('launch failed')));
    assert.ok(f.directories.every(directory => !fs.existsSync(directory)));
  });

  test('the ModBuilder facade delegates all orchestration to the native bridge', async () => {
    const calls: any[][] = [];
    const filename = path.resolve(__dirname, '../../builder/index.js');
    const exports: any = {}, nativeRequire = createRequire(filename);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require(name: string) {
      if (name === '../tools/build') { return { buildMods(...args: any[]) { calls.push(args); return Promise.resolve(true); } }; }
      return nativeRequire(name);
    } }, { filename });
    const logger = { log() {}, error() {}, warn() {} };
    const builder = new exports.ModBuilder(logger, (relative: string) => path.resolve('/extension', relative), { annoMods: '/mods', annoRda: '/rda' });
    assert.strictEqual(await builder.build('modinfo.json', { refreshAssets: true }), true);
    assert.strictEqual(calls[0][0], path.resolve('/extension/external'));
    assert.deepStrictEqual(Array.from(calls[0][1]), [path.resolve('modinfo.json')]);
    assert.strictEqual(calls[0][2].output, '/mods');
    assert.strictEqual(calls[0][2].annoRda, '/rda');
    assert.strictEqual(calls[0][2].refreshAssets, true);
  });
});
