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
      workspace: { getConfiguration: (_name: string, uri?: { fsPath: string }) => ({ get: (key: string) => configs.get(uri?.fsPath ?? '')?.[key] }) }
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
    assert.strictEqual(GamePaths.getGamePathSetting({ version: GameVersion.Anno7 }), 'rdaFolder');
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
      configs.set('1800.xml', { rdaFolder: folder });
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

  test('keeps extracted RDA caches separate for different installations', () => {
    let extractions = 0;
    const roots = new Map<string, string>();
    for (const name of ['first', 'second']) {
      const folder = path.join(root, name);
      fs.mkdirSync(path.join(folder, 'maindata'), { recursive: true });
      const archive = path.join(folder, 'maindata/config.rda');
      writeRda(archive, ['data/base/config/export/assets.xml']);
      fs.utimesSync(archive, new Date(2000, 0, 1), new Date(2000, 0, 1));
      roots.set(name + '.xml', folder);
    }
    const rda = load('../../data/rda', {
      vscode: {},
      '../editor': {
        getGamePath: (options: any) => roots.get(options.filePath),
        isGamePathExtracted: () => false, getGamePathSetting: () => '117.gamePath'
      },
      '../tools/rdaConsole': { extract(archive: string, output: string, filter: string) {
        extractions++;
        const file = path.join(output, filter);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, path.basename(path.dirname(path.dirname(archive))));
        return true;
      } }
    });
    rda.init({ globalStorageUri: { fsPath: path.join(root, 'storage') }, asAbsolutePath: (file: string) => file });
    const first = rda.getPatchTarget('first.xml', GameVersion.Anno8);
    const second = rda.getPatchTarget('second.xml', GameVersion.Anno8);
    assert.notStrictEqual(first, second);
    assert.strictEqual(fs.readFileSync(first, 'utf8'), 'first');
    assert.strictEqual(fs.readFileSync(second, 'utf8'), 'second');
    assert.strictEqual(rda.getPatchTarget('first.xml', GameVersion.Anno8), first);
    assert.strictEqual(extractions, 2);
  });
});
