/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import { GameVersion, gameVersionName } from '../../anno/gameVersion';

suite('game path setup hints', () => {
  let version = GameVersion.Anno7, gamePath: string | undefined;
  const load = (relative: string, mocks: Record<string, unknown>) => {
    const filename = require.resolve(relative), exports: any = {}, localRequire = createRequire(filename);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
      require: (name: string) => name in mocks ? mocks[name] : localRequire(name) }, { filename });
    return exports;
  };
  const parser = load('../../languages/xml/assetContext', {
    '../../editor/modContext': {}, '../../data/symbols': {}
  });
  let refreshes = 0;
  let configurationChanged: (event: any) => void;
  const hints = load('../../languages/xml/gamePathHint', {
    vscode: {
      InlayHintLabelPart: class { constructor(public value: string) {} },
      InlayHint: class { constructor(public position: number, public label: any[]) {} },
      EventEmitter: class { event = () => {}; fire() { refreshes++; } },
      languages: { registerInlayHintsProvider: () => ({}) },
      workspace: {
        onDidChangeConfiguration(callback: typeof configurationChanged) { configurationChanged = callback; },
        onDidSaveTextDocument: () => ({})
      }
    },
    '../../anno': { GameVersion, gameVersionName },
    '../../editor': { getGamePath: () => gamePath },
    '../../editor/modContext': { getForDocument: () => ({ version }) },
    '../../editor/formats': { isAnnoXml: () => true }, './assetContext': parser
  });
  const document = (source: string, scheme = 'file') => ({
    uri: { scheme, fsPath: '/fixture/assets.xml' }, getText: () => source, positionAt: (offset: number) => offset
  });
  const range = { contains: () => true };
  setup(() => { version = GameVersion.Anno7; gamePath = undefined; });

  test('places one command after the real ModOps opening tag for each game', () => {
    const source = '<!-- <ModOps> -->\n<ModOps\n>\n<ModOp/></ModOps>';
    for (const game of [GameVersion.Anno5, GameVersion.Anno7, GameVersion.Anno8]) {
      version = game;
      const doc = document(source), result = hints.provideGamePathHints(doc, range);
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].position, source.indexOf('\n>') + 2);
      assert.strictEqual(result[0].label[0].value, '\u00a0');
      assert.strictEqual(result[0].label[1].value, `Configure ${gameVersionName(game)} game path...`);
      assert.strictEqual(result[0].label[1].command.command, 'anno-modding-tools.configureGamePath');
      assert.strictEqual(result[0].label[1].command.arguments[0], game);
      assert.strictEqual(result[0].label[1].command.arguments[1], doc.uri);
    }
  });

  test('omits hints for configured games, unknown games, non-patches and excluded ranges', () => {
    const doc = document('<ModOps/>');
    gamePath = '/game';
    assert.strictEqual(hints.provideGamePathHints(doc, range).length, 0);
    gamePath = undefined;
    version = GameVersion.Auto;
    assert.strictEqual(hints.provideGamePathHints(doc, range).length, 0);
    version = GameVersion.Anno7;
    for (const source of ['<Assets/>', '<ModOps', '<!-- <ModOps/> -->']) {
      assert.strictEqual(hints.provideGamePathHints(document(source), range).length, 0);
    }
    assert.strictEqual(hints.provideGamePathHints(document('<ModOps/>', 'annoasset'), range).length, 0);
    assert.strictEqual(hints.provideGamePathHints(doc, { contains: () => false }).length, 0);
  });

  test('refreshes after current or legacy game-path settings change', () => {
    hints.activate({ subscriptions: [] });
    for (const key of ['anno.1800.gamePath', 'anno.rdaFolder', 'anno.117.gamePath', 'anno.2070.gamePath']) {
      configurationChanged({ affectsConfiguration: (setting: string) => setting === key });
    }
    assert.strictEqual(refreshes, 4);
  });

  test('template validation warnings offer the same setup command for the document game', () => {
    const actions = load('../../languages/xml/diagnostics/actions', {
      vscode: { CodeActionKind: { QuickFix: 'quickfix' }, CodeAction: class { constructor(public title: string) {} } },
      './life': {}, './issues': {}, '../../../anno/xml': {},
      '../../../utils': { removeNulls: (value: unknown) => value !== undefined },
      '../../../editor/modContext': { getForDocument: () => ({ version }) }
    });
    for (const game of [GameVersion.Anno5, GameVersion.Anno7, GameVersion.Anno8]) {
      version = game;
      const doc = document('<ModOps/>'), diagnostic = { code: 'asset-metadata-unavailable' };
      const [action] = new actions.AssetsCodeActionProvider().provideCodeActions(doc, undefined, { diagnostics: [diagnostic] }, undefined);
      assert.strictEqual(action.title, `Configure ${gameVersionName(game)} game path...`);
      assert.strictEqual(action.command.command, 'anno-modding-tools.configureGamePath');
      assert.strictEqual(action.command.arguments[0], game);
      assert.strictEqual(action.command.arguments[1], doc.uri);
      assert.strictEqual(action.diagnostics[0], diagnostic);
      assert.strictEqual(action.isPreferred, true);
    }
  });
});
