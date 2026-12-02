/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { GameVersion } from '../../anno/gameVersion';
import { writeRda } from '../rdaFixture';

function load(relative: string, overrides: Record<string, unknown>): any {
  const filename = require.resolve(relative);
  const localRequire = createRequire(filename);
  const exports = {};
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    exports, require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
  }, { filename });
  return exports;
}

suite('document game data paths', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno game data ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function contexts() {
    const configs = new Map<string, Record<string, string>>();
    const vscode = {
      Uri: { file: (fsPath: string) => ({ fsPath }) },
      workspace: { getConfiguration: (_name: string, uri?: { fsPath: string }) => ({ get: (key: string) => configs.get(uri?.fsPath ?? '')?.[key],
        inspect: (key: string) => ({ workspaceValue: configs.get(uri?.fsPath ?? '')?.[key] }) }) }
    };
    const GamePaths = load('../../editor/gamePaths', { vscode, './modContext': { getVersion: () => GameVersion.Anno8 } }).GamePaths;
    return { configs, GamePaths };
  }

  test('uses resource settings and the explicit game for mods and extracted data', () => {
    const { configs, GamePaths } = contexts();
    configs.set('first.xml', { modsFolder: path.join(root, 'mods'), rdaFolder: path.join(root, '1800') });
    configs.set('second.xml', { '117.modsFolder': path.join(root, 'mods117'), '117.gamePath': path.join(root, '117') });
    assert.strictEqual(GamePaths.getModsFolder({ filePath: 'first.xml', version: GameVersion.Anno7 }), path.join(root, 'mods'));
    assert.strictEqual(GamePaths.getGamePath({ filePath: 'first.xml', version: GameVersion.Anno7 }), path.join(root, '1800'));
    assert.strictEqual(GamePaths.getModsFolder({ filePath: 'second.xml', version: GameVersion.Anno8 }), path.join(root, 'mods117'));
    assert.strictEqual(GamePaths.getGamePath({ filePath: 'second.xml', version: GameVersion.Anno8 }), path.join(root, '117'));
    assert.strictEqual(GamePaths.hasGamePath({ filePath: 'missing.xml', version: GameVersion.Anno7 }), false);
    assert.strictEqual(GamePaths.getGamePathSetting({ version: GameVersion.Anno7 }), '1800.gamePath');
  });

  test('uses separate 2070 settings for extracted data and archive folders', () => {
    const { configs, GamePaths } = contexts();
    const extracted = path.join(root, '2070-extracted'), archives = path.join(root, '2070-archives');
    fs.mkdirSync(path.join(extracted, 'data/config/game'), { recursive: true });
    fs.writeFileSync(path.join(extracted, 'data/config/game/assets.xml'), '<AssetList/>');
    writeRda(path.join(archives, 'maindata/patch8.rda'), ['data/config/game/assets.xml']);
    for (const folder of [extracted, archives]) {
      configs.set('2070.xml', { '2070.gamePath': folder, '2070.modsFolder': path.join(root, 'mods2070'), '1800.gamePath': '/wrong' });
      const options = { filePath: '2070.xml', version: GameVersion.Anno5 };
      assert.strictEqual(GamePaths.getGamePath(options), folder);
      assert.strictEqual(GamePaths.ensureGamePath(options), true);
      assert.strictEqual(GamePaths.isGamePathExtracted(options), folder === extracted);
      assert.strictEqual(GamePaths.getModsFolder(options), path.join(root, 'mods2070'));
      assert.strictEqual(GamePaths.getGamePathSetting(options), '2070.gamePath');
    }
  });

  test('does not reuse extracted/archive status from another game installation', () => {
    const { configs, GamePaths } = contexts();
    const extracted = path.join(root, 'extracted');
    fs.mkdirSync(path.join(extracted, 'data/base/config/export'), { recursive: true });
    fs.writeFileSync(path.join(extracted, 'data/base/config/export/assets.xml'), '<AssetList/>');
    configs.set('first.xml', { '117.gamePath': extracted });
    configs.set('second.xml', { '117.gamePath': path.join(root, 'archive') });
    assert.strictEqual(GamePaths.isGamePathExtracted({ filePath: 'first.xml', version: GameVersion.Anno8 }), true);
    assert.strictEqual(GamePaths.isGamePathExtracted({ filePath: 'second.xml', version: GameVersion.Anno8 }), false);
    assert.strictEqual(GamePaths.isGamePathExtracted({ filePath: 'first.xml', version: GameVersion.Anno8 }), true);
  });

  test('keeps extracted 1800 paths compatible and accepts partial archive folders and installations', () => {
    const { configs, GamePaths } = contexts();
    const extracted = path.join(root, 'extracted'), archives = path.join(root, 'archives'), install = path.join(root, 'install');
    fs.mkdirSync(path.join(extracted, 'data/config/export/main/asset'), { recursive: true });
    writeRda(path.join(archives, 'data33.rda'), ['assets.xml']);
    writeRda(path.join(install, 'maindata/data19.rda'), ['texts_portuguese.xml']);
    for (const folder of [extracted, archives, install]) {
      configs.set('1800.xml', { '1800.gamePath': folder });
      const options = { filePath: '1800.xml', version: GameVersion.Anno7 };
      assert.strictEqual(GamePaths.ensureGamePath(options), true);
      assert.strictEqual(GamePaths.isGamePathExtracted(options), folder === extracted);
      assert.strictEqual(GamePaths.getGamePath(options), folder);
    }
  });

  test('accepts explicitly configured 117 archives without a game executable', () => {
    const { configs, GamePaths } = contexts();
    const folder = path.join(root, '117-archives');
    writeRda(path.join(folder, 'maindata/config.rda'), ['data/base/config/export/assets.xml']);
    configs.set('117.xml', { '117.gamePath': folder });
    const options = { filePath: '117.xml', version: GameVersion.Anno8 };
    assert.strictEqual(GamePaths.ensureGamePath(options), true);
    assert.strictEqual(GamePaths.isValidGamePath(folder, true), true);
    assert.strictEqual(GamePaths.isGamePathExtracted(options), false);
    assert.strictEqual(GamePaths.getModsFolder(options), path.join(folder, 'mods'));
  });

});
