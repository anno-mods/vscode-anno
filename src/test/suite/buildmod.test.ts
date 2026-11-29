/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { EventEmitter } from 'events';
import { createRequire } from 'module';

suite('deprecated buildmod.js wrapper', () => {
  function fixture(args: string[], success = true, waitForCancellation = false) {
    const filename = path.resolve(__dirname, '../../buildmod.js');
    const process: any = new EventEmitter();
    process.argv = ['node', filename, ...args];
    const calls: any[][] = [];
    const nativeRequire = createRequire(filename);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports: {}, __dirname: path.dirname(filename), process,
      console: { warn() {}, error() {} }, require(name: string) {
        if (name === './tools/build') { return { runNativeBuild(...args: any[]) {
          calls.push(args);
          if (waitForCancellation) { return new Promise(resolve => args[3].onCancellationRequested(() => resolve(success))); }
          return Promise.resolve(success);
        } }; }
        return nativeRequire(name);
      } }, { filename });
    return { process, calls };
  }

  test('requires input and does not create output directories itself', async () => {
    const f = fixture([]);
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(f.process.exitCode, 1);
    assert.deepStrictEqual(f.calls, []);
  });

  test('forwards native glob/options unchanged and propagates failure', async () => {
    const f = fixture(['mods/**/modinfo.json', '--force', '--output', 'mods with spaces'], false);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(Array.from(f.calls[0][1]), ['mods/**/modinfo.json', '--force', '--output', 'mods with spaces']);
    assert.strictEqual(f.process.exitCode, 1);
  });

  test('Ctrl-C requests native subtree cancellation and retains interrupt exit status', async () => {
    const f = fixture(['modinfo.json'], false, true);
    assert.strictEqual(f.calls[0][3].isCancellationRequested, false);
    f.process.emit('SIGINT');
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(f.calls[0][3].isCancellationRequested, true);
    assert.strictEqual(f.process.exitCode, 130);
    assert.strictEqual(f.process.listenerCount('SIGINT'), 0);
    assert.strictEqual(f.process.listenerCount('SIGTERM'), 0);
  });
  test('a successful native commit wins a late Ctrl-C request', async () => {
    const f = fixture(['modinfo.json'], true, true);
    f.process.emit('SIGINT');
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(f.process.exitCode, 0);
  });

});
