import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { extractZip } from '../../tools/curltar';

suite('portable dependency bundles', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno bundles ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  test('extracts ZIP files into a new directory, preserving nested and Unicode names', () => {
    const destination = path.join(root, 'new output');
    const archive = path.resolve(__dirname, '../../../src/test/suite/data/bundle.zip');
    extractZip(archive, destination);
    assert.strictEqual(fs.readFileSync(path.join(destination, 'nested/file.txt'), 'utf8'), 'example');
    assert.strictEqual(fs.readFileSync(path.join(destination, 'space ü.txt'), 'utf8'), 'unicode');
    fs.writeFileSync(path.join(destination, 'nested/file.txt'), 'old data');
    extractZip(archive, destination);
    assert.strictEqual(fs.readFileSync(path.join(destination, 'nested/file.txt'), 'utf8'), 'example');
  });

  for (const fail of [false, true]) {
    test(`a ${fail ? 'failed' : 'successful'} download never exposes a partial cache file`, () => {
      const file = require.resolve('../../tools/curltar');
      const localRequire = createRequire(file);
      const exports = {} as typeof import('../../tools/curltar');
      const target = path.join(root, 'dependency.zip');
      fs.writeFileSync(target, 'previous archive');
      vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
        exports, process,
        require: (name: string) => name === 'child_process' ? { execFileSync(command: string, args: string[]) {
          assert.strictEqual(command, 'curl');
          assert.ok(args.includes('-fL'));
          assert.strictEqual(fs.readFileSync(target, 'utf8'), 'previous archive');
          fs.writeFileSync(args[args.indexOf('-o') + 1], fail ? 'partial' : 'complete');
          if (fail) { throw new Error('HTTP 404'); }
        } } : localRequire(name)
      });
      if (fail) { assert.throws(() => exports.downloadFile('https://example.com/mod.zip', target), /404/); }
      else { exports.downloadFile('https://example.com/mod.zip', target); }
      assert.strictEqual(fs.readFileSync(target, 'utf8'), fail ? 'previous archive' : 'complete');
      assert.deepStrictEqual(fs.readdirSync(root), ['dependency.zip']);
    });
  }
});
