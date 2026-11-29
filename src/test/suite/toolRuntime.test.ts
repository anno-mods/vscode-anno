import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { resolveTool, tools } from '../../tools/runtime';

suite('portable tool selection', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno tools ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });
  function write(file: string) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, '');
    fs.chmodSync(target, 0o755);
    return target;
  }

  test('preserves the bundled Windows executable paths', () => {
    const file = write('FileDBReader/FileDBReader.exe');
    assert.deepStrictEqual(resolveTool(root, 'filedb', 'win32', 'x64'), { file, args: [] });
  });
  for (const platform of ['darwin', 'linux'] as const) {
    test(`selects the matching ${platform} architecture without running Windows tools`, () => {
      write('annomod.exe');
      write(`bin/${platform}-x64/annomod`);
      assert.throws(() => resolveTool(root, 'annomod', platform, 'arm64'), /not installed/);
      const file = write(`bin/${platform}-arm64/annomod`);
      assert.deepStrictEqual(resolveTool(root, 'annomod', platform, 'arm64'), { file, args: [] });
    });
    test(`uses the portable managed assembly on ${platform}`, () => {
      write('FileDBReader/FileDBReader.exe');
      const assembly = write('managed/FileDBReader/FileDBReader.dll');
      assert.deepStrictEqual(resolveTool(root, 'filedb', platform, 'arm64'),
        { file: 'dotnet', args: [assembly], managed: true });
    });
  }
  test('reports missing native tools without selecting an exe through Wine', () => {
    write('annotex.exe');
    assert.throws(() => resolveTool(root, 'annotex', 'darwin', 'arm64'), /annotex is not installed for darwin-arm64/);
  });
  for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['linux', 'x64']] as const) {
    test(`models use one upstream binary on ${platform}-${arch}`, () => {
      write('rdm4-bin-plant.exe');
      write(`bin/${platform}-${arch}/rdm4-bin-plant`);
      const file = write(platform === 'win32' ? 'rdm4-bin.exe' : `bin/${platform}-${arch}/rdm4-bin`);
      assert.deepStrictEqual(resolveTool(root, 'rdm', platform, arch), { file, args: [] });
      assert.ok(!('rdmPlant' in tools));
    });
  }
  test('passes the managed assembly and user arguments separately, including spaces', () => {
    const assembly = write('managed/FileDBReader/FileDBReader.dll');
    const filename = require.resolve('../../tools/runtime');
    const localRequire = createRequire(filename);
    const exports = {} as typeof import('../../tools/runtime');
    const calls: { file: string; args: string[] }[] = [];
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, process: { platform: 'darwin', arch: 'arm64' },
      require: (name: string) => name === 'child_process' ? { execFileSync(file: string, args: string[]) {
        calls.push({ file, args: Array.from(args) });
        return 'converted';
      } } : localRequire(name)
    });
    assert.strictEqual(exports.runToolSync(root, 'filedb', ['-f', '/source folder/example.rdp'], { encoding: 'utf8' }), 'converted');
    assert.deepStrictEqual(calls, [{ file: 'dotnet', args: [assembly, '-f', '/source folder/example.rdp'] }]);
  });

});
