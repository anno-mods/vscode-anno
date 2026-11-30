/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

suite('diff command target routing (#60)', () => {
  for (const game of [7, 8]) {
    test(`game ${game} resolves the selected file asynchronously without an active editor`, async () => {
      const filename = require.resolve('../../features/commands/showDiff');
      const localRequire = createRequire(filename), exports: any = {};
      const mod = path.resolve('mod'), file = path.join(mod, 'data/config/engine/camera.xml');
      const target = path.resolve('vanilla/data/config/engine/camera.xml');
      const calls: unknown[][] = [];
      let finish!: (file: string) => void;
      const extracted = new Promise<string>(resolve => { finish = resolve; });
      const overrides: Record<string, any> = {
        fs: { existsSync: (file: string) => file === target },
        vscode: { window: {}, workspace: { getWorkspaceFolder: () => undefined } },
        '../../anno': { findModRoot: () => mod, ModInfo: { read: () => ({ game }) }, GameVersion: { Anno7: 7 } },
        '../../editor': { ensureGamePath: () => true, getModsFolder: () => undefined },
        '../../data/rda': { getPatchTargetAsync: (...args: unknown[]) => { calls.push(args); return extracted; } },
        '../../data/modRegistry': { ModRegistry: { useAsync: async () => {} } },
        '../channel': {}, '../../editor/modContext': {}, '../../editor/text': {}, '../../tools/annomod': {}
      };
      vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
        require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
      const request = exports.ShowDiffCommand.gatherPaths({ fsPath: file });
      assert.deepStrictEqual(calls, [[file, game, mod]]);
      finish(target);
      assert.strictEqual((await request).originalPath, target);
    });
  }
});
