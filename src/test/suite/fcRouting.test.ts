/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('FC conversion routing', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno fc routing ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  test('commands and both builders invoke annomod fc', async () => {
    const calls: { tool: string; args: string[] }[] = [];
    const commands = new Map<string, (uri: { fsPath: string }) => void>();
    const load = (relative: string) => {
      const filename = path.resolve(__dirname, relative);
      const nativeRequire = createRequire(filename);
      const exports: any = {};
      vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, console,
        require(name: string) {
          if (name.endsWith('/runtime')) {
            return { runToolSync(_external: string, tool: string, args: string[]) {
              calls.push({ tool, args: Array.from(args) });
              return Buffer.from('');
            } };
          }
          if (name === 'vscode') {
            return { commands: { registerCommand(name: string, callback: (uri: { fsPath: string }) => void) {
              commands.set(name, callback); return { dispose() {} };
            } } };
          }
          if (name.endsWith('/channel')) { return { log() {} }; }
          if (name.endsWith('/annoXml')) {
            return { default: { fromFile: () => ({ toString: () => '<Root/>' }) } };
          }
          return nativeRequire(name);
        }
      }, { filename });
      return exports;
    };
    load('../../features/commands/fcConverter.js').FcConverter.register({ asAbsolutePath: (p: string) => p });
    const source = path.join(root, 'input.cf7');
    commands.get('anno-modding-tools.convertFcCf7')!({ fsPath: path.join(root, 'input.fc') });
    commands.get('anno-modding-tools.convertCf7Fc')!({ fsPath: source });
    const cf7 = new (load('../../builder/converter/cf7.js').Cf7Converter)();
    assert.strictEqual(await cf7.run(['input.cf7'], root, path.join(root, 'out'), {}), true);

    fs.writeFileSync(path.join(root, 'base.cfg'), '<Root/>');
    fs.writeFileSync(path.join(root, 'base.cf7'), '<Root/>');
    fs.writeFileSync(path.join(root, 'variant.cfg.yaml'), 'variant:\n  source: base.cfg\n');
    const yaml = new (load('../../builder/converter/cfgyaml.js').CfgYamlConverter)();
    assert.strictEqual(await yaml.run(['variant.cfg.yaml'], root, path.join(root, 'out'), {
      modCache: { use() {}, include() {} }
    }), true);
    assert.deepStrictEqual(calls.map(call => call.tool), ['annomod', 'annomod', 'annomod', 'annomod']);
    assert.deepStrictEqual(calls.map(call => call.args[0]), ['fc', 'fc', 'fc', 'fc']);
    assert.deepStrictEqual(calls.map(call => call.args.includes('-r')), [true, false, false, false]);
    assert.deepStrictEqual(calls.map(call => call.args.includes('-w')), [false, true, true, true]);
    assert.deepStrictEqual(calls.map(call => call.args.includes('-y')), [false, false, true, true]);
  });
});
