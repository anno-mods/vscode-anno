/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('RDP reader output', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-rdp-test-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function load(convert: (file: string, args: string[], options: { cwd: string }) => Buffer) {
    const file = require.resolve('../../tools/rdp');
    const localRequire = createRequire(file);
    const exports = {} as typeof import('../../tools/rdp');
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      exports,
      require: (name: string) => name === './runtime' ? { runToolSync(external: string, tool: string, args: string[], options: { cwd: string }) {
        assert.strictEqual(tool, 'annomod');
        return convert(path.join(external, 'annomod.exe'), args, options);
      } }
        : name === '../utils/logger' ? { log() {}, error() {} } : localRequire(name)
    }, { filename: file });
    exports.init(path.join(root, 'external'));
    return exports.Rdp;
  }

  for (const filename of ['sparks.rdp', 'sparks.effect.rdp']) {
    test(`reads ${filename} using explicit codec output without touching nearby XML`, async () => {
      const source = path.join(root, filename);
      const nearby = path.join(root, path.parse(filename).name + '.xml');
      fs.writeFileSync(source, 'binary');
      fs.writeFileSync(nearby, 'keep this XML');
      let temporary = '';
      const Rdp = load((binary, args, options) => {
        assert.strictEqual(binary, path.join(root, 'external/annomod.exe'));
        assert.deepStrictEqual(Array.from(args.slice(0, 2)), ['rdp', '--decode']);
        assert.strictEqual(args[2], source);
        assert.notStrictEqual(options.cwd, root);
        temporary = options.cwd;
        fs.writeFileSync(args[args.indexOf('-o') + 1],
          '<Content><FrameCount>12</FrameCount></Content>');
        return Buffer.from('');
      });

      const result = await Rdp.fromRdp(path.relative(process.cwd(), source));
      assert.strictEqual(result?.content().FrameCount, '12');
      assert.strictEqual(fs.readFileSync(nearby, 'utf8'), 'keep this XML');
      assert.strictEqual(fs.readFileSync(source, 'utf8'), 'binary');
      assert.ok(!fs.existsSync(temporary));
    });
  }

  for (const fails of [false, true]) {
    test(`cleans up after ${fails ? 'a converter failure' : 'invalid converter XML'}`, async () => {
      let temporary = '';
      const Rdp = load((_binary, args, options) => {
        temporary = options.cwd;
        fs.writeFileSync(args[args.indexOf('-o') + 1], '<invalid');
        if (fails) { throw new Error('conversion failed'); }
        return Buffer.from('');
      });
      assert.strictEqual(await Rdp.fromRdp(path.join(root, 'sparks.rdp')), undefined);
      assert.ok(!fs.existsSync(temporary));
    });
  }
});
