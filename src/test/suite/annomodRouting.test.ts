/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

import { GameVersion } from '../../anno/gameVersion';

suite('annomod game selection', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-annomod-routing-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  test('reports timeouts alongside partial patch errors and suppresses cancelled analysis', async () => {
    const filename = require.resolve('../../tools/annomod'), localRequire = createRequire(filename), exports: any = {};
    let failure: any;
    const overrides: Record<string, any> = {
      './nativeGameData': { requireNativeGameData() {} },
      './runtime': { runToolSync() { throw failure; }, async runTool() { throw failure; } },
      '../anno': { GameVersion, ModInfo: { read: () => ({ game: GameVersion.Anno8, path: root }) } },
      '../data/modRegistry': { ModRegistry: { use() {}, resolveDependencies: () => ({ mods: [] }) } },
      '../utils/logger': { error(message: string) { assert.fail(message); } }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
      require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
    exports.init((relative: string) => path.resolve(root, relative));
    const args = ['original.xml', root, 'assets.xml', 'assets.xml', '<ModOps/>', undefined];
    for (const reason of [{ killed: true }, { code: 'ETIMEDOUT' }]) {
      failure = { ...reason, stdout: '[error] mod: Invalid patch (assets.xml:2)' };
      for (const result of [exports.fetchIssues(...args), await exports.fetchIssuesAsync(...args)]) {
        assert.ok(result.some((issue: any) => issue.error && issue.message === 'Invalid patch'));
        const timeout = result.find((issue: any) => issue.code === 'modop-analysis-timeout');
        assert.ok(timeout);
        assert.strictEqual(timeout.error, false);
        assert.strictEqual(timeout.line, 0);
        assert.strictEqual(timeout.message, 'Live ModOp analysis timed out after 30 seconds.');
      }
    }
    const cancelled = await exports.fetchIssuesAsync(...args, { isCancellationRequested: true });
    assert.strictEqual(cancelled.length, 0);
  });

  for (const platform of ['win32', 'darwin', 'linux']) {
    for (const game of [GameVersion.Anno5, GameVersion.Anno7, GameVersion.Anno8]) {
      test(`all commands select the correct game for game ${game} on ${platform}`, () => {
        const calls: { binary: string; args: string[] }[] = [];
        const gameName = game === GameVersion.Anno5 ? '2070' : game === GameVersion.Anno8 ? '117' : '1800';
        const modPath = path.join(root, 'mod');
        const tempPath = path.join(root, 'cache');
        const testPath = path.join(root, 'tests');
        for (const folder of [modPath, tempPath, testPath]) {
          fs.mkdirSync(folder);
        }
        const xml = '<Test />';
        fs.writeFileSync(path.join(testPath, 'simple-input.xml'), xml);
        fs.writeFileSync(path.join(testPath, 'simple-expectation.xml'), xml);
        const modulePath = path.resolve(__dirname, '../../tools/annomod.js');
        const nativeRequire = createRequire(modulePath);
        const exports: any = {};
        const require = (name: string) => {
          if (name === './nativeGameData') {
            return { requireNativeGameData(_external: string, version: number) { assert.strictEqual(version, game); } };
          }
          if (name === './runtime') {
            return { runToolSync(external: string, tool: string, args: string[]) {
              const binary = path.join(external, tool + (platform === 'win32' ? '.exe' : ''));
              return (require('child_process') as any).execFileSync(binary, args);
            } };
          }
          if (name === 'child_process') {
            return { execFileSync(binary: string, args: string[]) {
              calls.push({ binary, args: Array.from(args) });
              if (args.includes('-o')) {
                fs.writeFileSync(args[args.indexOf('-o') + 1], xml);
              }
              return args.includes('diff') ? 'log##annodiff##patched##annodiff##original' : '';
            } };
          }
          if (name === '../anno') {
            return {
              GameVersion,
              findModRoot: () => modPath,
              ModInfo: {
                readVersion(folder: string) {
                  assert.strictEqual(folder, modPath);
                  return game;
                },
                read: () => ({ game, path: modPath, getRequiredLoadAfter: () => [] })
              }
            };
          }
          if (name === '../data/modRegistry') {
            return { ModRegistry: { use() {}, resolveDependencies: () => ({ mods: [], missing: [] }) } };
          }
          if (name === '../utils/logger') {
            return { log() {}, warn() {}, error(message: string) { assert.fail(message); } };
          }
          return nativeRequire(name);
        };
        vm.runInNewContext(fs.readFileSync(modulePath, 'utf8'), {
          exports, require, process: { platform }, console, Buffer
        }, { filename: modulePath });
        exports.init((relative: string) => path.resolve(root, relative));
        const patch = path.join(modPath, 'assets.xml');
        assert.strictEqual(exports.test(testPath, modPath, patch, tempPath), true);
        exports.show('123', patch, game);
        exports.fetchIssues(patch, modPath, patch, patch, '<ModOps />', undefined);
        fs.writeFileSync(patch, '<AssetList/>');
        const diff = exports.diff(patch, '<ModOps />', patch, modPath, undefined);
        assert.strictEqual(diff.patched, 'patched');
        assert.strictEqual(diff.original, 'original');
        const expected = path.join(root, 'external', `annomod${platform === 'win32' ? '.exe' : ''}`);
        assert.deepStrictEqual(calls.map(call => call.binary), [expected, expected, expected, expected]);
        assert.deepStrictEqual(calls.map(call => call.args.slice(0, 2)), [['patch', gameName], ['show', gameName], ['patch', gameName], ['diff', gameName]]);
      });
    }
  }
});
