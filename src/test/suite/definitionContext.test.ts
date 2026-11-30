import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';

function harness(game: number, template: string) {
  const filename = require.resolve('../../languages/xml/assetsSymbolProvider');
  const localRequire = createRequire(filename);
  const exports = {} as typeof import('../../languages/xml/assetsSymbolProvider');
  let activeGame = game, activeFile = '/mods/original/assets.xml';
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const asset = { guid: '100', template };
  const calls: [string, number, string][] = [];
  const record = (method: string, version: number, source: string) => { calls.push([method, version, source]); };
  const mocks: Record<string, unknown> = {
    vscode: {
      Uri: { from: (value: unknown) => value, file: (file: string) => ({ scheme: 'file', fsPath: file }) },
      Position: class { constructor(public line: number, public character: number) {} },
      Location: class { constructor(public uri: unknown, public range: unknown) {} },
      SymbolKind: { Class: 4 },
      SymbolInformation: class { constructor(public name: string, public kind: number, public containerName: string, public location: unknown) {} }
    },
    '../../anno': {}, '../../anno/xml': { guidNamed: () => asset.guid },
    '../../data/rda': {}, '../../tools/annomod': {},
    '../../editor/formats': { isAnnoXml: () => true },
    '../../editor/modContext': {
      getForDocument: () => ({ version: game }), getVersion: () => activeGame,
      get: () => ({ document: { fileName: activeFile } })
    },
    '../../data/symbols': { SymbolRegistry: {
      ensureLoaded(version: number, source: string) { record('load', version, source); return pending; },
      resolve(_guid: string, version: number, source: string) { record('resolve', version, source); return asset; },
      all(version: number, source: string) { record('all', version, source); return new Map([[asset.guid, asset]]); },
      resolveTemplate(_asset: unknown, version: number, source: string) { record('template', version, source); }
    } }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
    require: (name: string) => name in mocks ? mocks[name] : localRequire(name)
  }, { filename });
  const document = { fileName: activeFile, version: 1, isClosed: false,
    getWordRangeAtPosition: () => ({}), getText: () => '100' };
  return { providers: exports, document, calls, switchEditor() { activeGame = game === 7 ? 8 : 7; activeFile = '/mods/other/assets.xml'; release(); } };
}

suite('definition game context', () => {
  for (const game of [7, 8]) {
    for (const template of ['Product', 'InfoTip']) {
      test(`game ${game} ${template} definitions retain the requested game across a cold-load editor switch`, async () => {
        const h = harness(game, template);
        const token = { isCancellationRequested: false };
        const result = new h.providers.DefinitionProvider().provideDefinition(h.document as any, {} as any, token as any);
        h.switchEditor();
        const location = await result as any;
        assert.strictEqual(location.uri.scheme, (template === 'InfoTip' ? 'annoinfotip' : 'annoasset') + game);
        assert.strictEqual(location.uri.path, '100');
        assert.deepStrictEqual(h.calls, [['load', game, h.document.fileName], ['resolve', game, h.document.fileName]]);
      });
    }
    test(`game ${game} workspace symbols retain the original game and source across a cold-load editor switch`, async () => {
      const h = harness(game, 'Product');
      const result = new h.providers.WorkspaceSymbolProvider().provideWorkspaceSymbols('', { isCancellationRequested: false } as any);
      h.switchEditor();
      const symbols = await result;
      assert.strictEqual(symbols[0].location.uri.scheme, 'annoasset' + game);
      assert.deepStrictEqual(h.calls, ['load', 'all', 'template'].map(method => [method, game, h.document.fileName]));
    });
  }
});
