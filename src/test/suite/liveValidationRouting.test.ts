/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as vscode from 'vscode';
import { gameDataPaths } from '../../anno/gameDataPaths';
import { isAssetsXml } from '../../editor/formats';

suite('live validation patch routing', () => {
  for (const version of [5, 7, 8]) {
    const assets = gameDataPaths(version).assets;
    const files = [
      { relative: assets, asset: true },
      { relative: assets.replace('assets.xml', 'assets_example.xml'), asset: true },
      { relative: 'data/fragments/buildings.include.xml', asset: true },
      { relative: 'data/config/game/asset/buildings.xml', asset: true },
      { relative: 'data/config/engine/camera.xml', asset: false },
      { relative: gameDataPaths(version).templates, asset: false },
      { relative: version === 8 ? 'data/base/config/gui/texts_english.xml' : 'data/config/gui/texts_english.xml', asset: false },
      { relative: 'data/graphics/model.cfg.xml', asset: false },
      { relative: 'data/graphics/model.fc.xml', asset: false },
      { relative: 'data/infotips/export.bin.xml', asset: false }
    ];
    for (const languageId of ['xml', 'anno-xml']) {
      for (const { relative, asset } of files) {
        test(`game ${version} ${languageId} routes ${relative} to ${asset ? 'the main asset patch' : 'itself'}`, async () => {
          const root = path.resolve('routing-mod'), file = path.join(root, relative);
          const expected = asset ? path.join(root, assets) : file;
          const uri = vscode.Uri.file(file);
          const document = { uri, fileName: file, languageId, version: 1, lineCount: 1, isClosed: false,
            getText: () => '<ModOps/>' } as vscode.TextDocument;
          const requested: unknown[][] = [], patched: unknown[][] = [];
          const filename = require.resolve('../../languages/xml/diagnostics/life');
          const localRequire = createRequire(filename), exports: any = {};
          const target = { source: path.resolve('game'), path: asset ? assets : relative };
          const overrides: Record<string, any> = {
            vscode: { ...vscode, window: { createTextEditorDecorationType: () => ({}) },
              workspace: { getConfiguration: () => ({ get: () => 80 }) },
              languages: { createDiagnosticCollection: () => ({ set() {}, delete() {} }) } },
            '../../../anno': { findModRoot: () => root, ModInfo: { readVersion: () => version },
              getAssetsXmlPath: () => path.join(root, assets) },
            '../../../editor': { getModsFolder: () => undefined, hasGamePath: () => true },
            '../../../data/rda': { getPatchTargetAsync: async (...args: unknown[]) => { requested.push(args); return target; } },
            '../../../tools/annomod': { fetchIssuesAsync: async (...args: unknown[]) => { patched.push(args); return []; } }
          };
          vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
            require: (name: string) => overrides[name] ?? localRequire(name) }, { filename });
          await exports.refresh({}, document);
          assert.deepStrictEqual(requested, [[expected, version, root]]);
          assert.strictEqual(patched[0][0], target);
          assert.strictEqual(patched[0][2], expected);
          assert.strictEqual(patched[0][3], path.relative(root, file));
        });
      }
    }
  }

  test('recognizes Windows asset paths without treating other XML as assets', () => {
    for (const [fileName, expected] of [['C:\\mod\\data\\config\\game\\asset\\building.xml', true],
      ['C:\\mod\\data\\config\\gui\\texts_english.xml', false]] as const) {
      assert.strictEqual(isAssetsXml({ fileName, languageId: 'anno-xml', lineCount: 1 } as vscode.TextDocument), expected);
    }
  });
});
