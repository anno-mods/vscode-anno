/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

import { GameVersion } from '../../anno';
import * as xml from '../../anno/xml';

suite('mixed-game XML analysis', () => {
  let root: string;

  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-mixed-analysis-')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function harness(activeGame: GameVersion) {
    const events = new Map<string, ((event: any) => unknown)[]>();
    const timers = new Map<number, () => unknown>();
    const published = new Map<string, any[]>();
    const analyzed = new Map<string, any>();
    const pathChecks: { document: any; version: GameVersion }[] = [];
    const modFolderRequests: any[] = [];
    const commands: unknown[][] = [];
    let nextTimer = 0;
    const subscribe = (name: string) => (callback: (event: any) => unknown) => {
      events.set(name, [...(events.get(name) ?? []), callback]);
      return { dispose() {} };
    };
    class Position {
      constructor(public line: number, public character: number) {}
    }
    class Range {
      start: Position;
      end: Position;
      constructor(a: number | Position, b: number | Position, c?: number, d?: number) {
        this.start = typeof a === 'number' ? new Position(a, b as number) : a;
        this.end = typeof a === 'number' ? new Position(c!, d!) : b as Position;
      }
    }
    function document(game: GameVersion, source: string, options: { outsideMod?: boolean; scheme?: string } = {}) {
      const folder = path.join(root, options.outsideMod ? 'outside' : `anno-${game}`);
      fs.mkdirSync(folder, { recursive: true });
      if (!options.outsideMod) {
        const meta = JSON.stringify({ ModID: `test-${game}`, Anno: game });
        fs.writeFileSync(path.join(folder, game === GameVersion.Anno8 ? 'modinfo.jsonc' : 'modinfo.json'), meta);
      }
      const fileName = path.join(folder, 'assets_mixed.xml');
      fs.writeFileSync(fileName, source);
      const scheme = options.scheme ?? 'file';
      const uri = { scheme, fsPath: fileName, toString: () => `${scheme}:${fileName}` };
      const doc = {
        uri, fileName, languageId: 'anno-xml', version: 1, source,
        get lineCount() { return this.source.split('\n').length; },
        getText() { return this.source; },
        lineAt(line: number) {
          const text = this.source.split('\n')[line];
          return { text, range: new Range(line, 0, line, text.length) };
        }
      };
      return doc;
    }
    const docs = new Map([
      [GameVersion.Anno7, document(GameVersion.Anno7, '<ModOps>\n  <ModOp GUID="190611" Type="merge" Path="/" />\n</ModOps>')],
      [GameVersion.Anno8, document(GameVersion.Anno8, '<ModOps>\n  <ModOp GUID="190611" Add="/Values" />\n</ModOps>')]
    ]);
    const vscode = {
      Position, Range,
      Uri: { parse: (value: string) => value },
      EventEmitter: class {
        private callbacks: ((value: any) => void)[] = [];
        event = (callback: (value: any) => void) => { this.callbacks.push(callback); return { dispose() {} }; };
        fire(value: any) { this.callbacks.forEach(callback => callback(value)); }
      },
      Diagnostic: class {
        constructor(public range: Range, public message: string, public severity: number) {}
      },
      DiagnosticSeverity: { Error: 0, Warning: 1 },
      CodeActionKind: { QuickFix: 'quickfix' },
      CodeAction: class { constructor(public title: string, public kind: string) {} },
      WorkspaceEdit: class {
        edits: any[] = [];
        replace(uri: any, range: Range, text: string) { this.edits.push({ uri, range, text }); }
      },
      window: { activeTextEditor: { document: docs.get(activeGame)! } as any, onDidChangeActiveTextEditor: subscribe('active') },
      commands: { executeCommand(...args: unknown[]) { commands.push(args); } },
      languages: { createDiagnosticCollection: () => ({
        set(uri: any, diagnostics: any[]) { published.set(uri.toString(), diagnostics); },
        delete(uri: any) { published.delete(uri.toString()); }
      }) },
      workspace: {
        textDocuments: [...docs.values()],
        getConfiguration: () => ({ inspect: () => undefined, get: (key: string) => key === 'checkFileNames' || key === 'liveModopAnalysis.validate' ? false : undefined }),
        onDidChangeTextDocument: subscribe('change'), onDidSaveTextDocument: subscribe('save'),
        onDidRenameFiles: subscribe('rename'), onDidDeleteFiles: subscribe('delete'),
        onDidCloseTextDocument: subscribe('close'), onDidChangeConfiguration: subscribe('configuration')
      }
    };
    function load(relative: string, overrides: Record<string, unknown>) {
      const filename = require.resolve(relative);
      const localRequire = createRequire(filename);
      const exports = {};
      vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        exports, require: (name: string) => name in overrides ? overrides[name] : localRequire(name),
        setTimeout(callback: () => unknown) { timers.set(++nextTimer, callback); return nextTimer; },
        clearTimeout(id: number) { timers.delete(id); }
      }, { filename });
      return exports as any;
    }
    const context = { subscriptions: [] };
    const modContext = load('../../editor/modContext', { vscode });
    modContext.activate(context);
    modContext.get();
    const formats = load('../../editor/formats', { vscode });
    const text = load('../../editor/text', { vscode });
    const editor = {
      ModContext: modContext,
      isActive: () => modContext.getVersion() !== GameVersion.Auto,
      getGamePath() { return undefined; },
      getModsFolder(options: any) { modFolderRequests.push(options); }
    };
    const issues = load('../../languages/xml/diagnostics/issues', {
      vscode, '../../../editor': editor, '../../../editor/text': text, '../../../editor/formats': formats,
      '../versionChecks': { checkFilePaths(document: any, version: GameVersion) { pathChecks.push({ document, version }); return []; } }
    });
    const actions = load('../../languages/xml/diagnostics/actions', {
      vscode, './issues': issues, './life': {}, '../../../editor/modContext': modContext
    });
    const analyzer = load('../../languages/xml/analyzer', {
      vscode, '../../anno/xml': xml, '../../editor': editor, '../../editor/modContext': modContext,
      '../../editor/formats': formats, './decorations': { refresh() {} }, './diagnostics': issues,
      './diagnostics/life': { clear() {}, refresh() { throw new Error('Live validation must stay disabled in these tests.'); } }
    });
    analyzer.activate(context);
    analyzer.staticAnalyzer.onAnalyzed((result: any) => analyzed.set(result.document.uri.toString(), result));
    async function emit(name: string, value: unknown) {
      for (const callback of events.get(name) ?? []) { await callback(value); }
    }
    return {
      docs, document, modContext, pathChecks, modFolderRequests, commands,
      result: (doc: any) => analyzed.get(doc.uri.toString()),
      diagnostics: (doc: any) => published.get(doc.uri.toString()) ?? [],
      quickFixes(doc: any, diagnostics: any[]) {
        return new actions.AssetsCodeActionProvider().provideCodeActions(doc, undefined, { diagnostics }, undefined);
      },
      async flush() {
        const callbacks = [...timers.values()]; timers.clear();
        await Promise.all(callbacks.map(callback => callback()));
        await Promise.resolve();
      },
      async change(doc: any, source?: string) {
        if (source !== undefined) { doc.source = source; }
        doc.version++;
        await emit('change', { document: doc });
      },
      async saveMetadata(game: GameVersion, version: GameVersion) {
        const doc = docs.get(game)!;
        const fileName = path.join(path.dirname(doc.fileName), game === GameVersion.Anno8 ? 'modinfo.jsonc' : 'modinfo.json');
        fs.writeFileSync(fileName, JSON.stringify({ ModID: `test-${game}`, Anno: version }));
        await emit('save', { fileName, languageId: game === GameVersion.Anno8 ? 'jsonc' : 'json',
          uri: { scheme: 'file', fsPath: fileName } });
      },
      async activate(doc?: any) {
        vscode.window.activeTextEditor = doc ? { document: doc } : undefined;
        await emit('active', vscode.window.activeTextEditor);
      },
      ensure: (doc: any) => analyzer.staticAnalyzer.ensure(doc)
    };
  }

  test('Anno 2070 accepts the warehouse example short syntax and applies shared XPath checks', async () => {
    const h = harness(GameVersion.Anno7);
    await h.flush();
    const document = h.document(GameVersion.Anno5, '<ModOps>\n  <ModOp Replace="@10035/Warehouse/Capacity">\n    <Capacity>80</Capacity>\n  </ModOp>\n</ModOps>');
    await h.change(document);
    await h.flush();
    assert.strictEqual(h.result(document).gameVersion, GameVersion.Anno5);
    assert.strictEqual(h.diagnostics(document).length, 0);
    await h.change(document, '<ModOps><ModOp Replace="@10035/Values/Warehouse/Capacity"><Capacity>80</Capacity></ModOp></ModOps>');
    await h.flush();
    assert.ok(h.diagnostics(document).some(item => item.code === 'xpath-at-values'));
  });

  for (const [active, background] of [[GameVersion.Anno7, GameVersion.Anno8], [GameVersion.Anno8, GameVersion.Anno7]]) {
    test(`uses Anno ${background} for background analysis while Anno ${active} is active`, async () => {
      const h = harness(active);
      await h.flush();
      const doc = h.docs.get(background)!;
      h.commands.length = 0;
      await h.change(doc);
      await h.flush();

      assert.strictEqual(h.result(doc).assets.gameVersion, background);
      assert.strictEqual(h.result(doc).gameVersion, background);
      assert.ok(h.pathChecks.some(check => check.document === doc && check.version === background));
      assert.ok(h.modFolderRequests.some(options => options.filePath === doc.fileName && options.version === background));
      assert.strictEqual(h.commands.length, 0, 'background diagnostics must not change the active editor context');
      const diagnostics = h.diagnostics(doc);
      assert.strictEqual(diagnostics.some(item => item.code === 'game-buildings-with-maintenance'), background === GameVersion.Anno7);
      assert.strictEqual(diagnostics.some(item => item.code === 'xpath-short-values'), background === GameVersion.Anno8);
      assert.ok(!diagnostics.some(item => item.message === 'Attribute `Add` is not allowed.'));
      const result = h.result(doc);
      await h.activate(doc);
      assert.strictEqual(await h.ensure(doc), result, 'switching editors must preserve the correctly typed cached result');
    });

    test(`uses Anno ${background} for quick fixes while Anno ${active} is active`, async () => {
      const h = harness(active);
      await h.flush();
      const doc = h.docs.get(background)!;
      await h.change(doc);
      await h.flush();
      const code = background === GameVersion.Anno7 ? 'game-buildings-with-maintenance' : 'xpath-short-values';
      const diagnostic = h.diagnostics(doc).find(item => item.code === code);
      assert.ok(diagnostic);
      const fixes = h.quickFixes(doc, [diagnostic]);
      assert.strictEqual(fixes.length, 1);
      assert.strictEqual(fixes[0].edit.edits[0].uri, doc.uri);
      assert.strictEqual(fixes[0].edit.edits[0].text, background === GameVersion.Anno7 ? '368' : '');
    });
  }

  test('publishes background diagnostics when the active document has no mod context', async () => {
    const h = harness(GameVersion.Anno7);
    await h.flush();
    const outside = h.document(GameVersion.Auto, '<ModOps/>', { outsideMod: true });
    await h.activate(outside);
    const background = h.docs.get(GameVersion.Anno8)!;
    await h.change(background);
    await h.flush();
    assert.strictEqual(h.modContext.getVersion(), GameVersion.Auto);
    assert.ok(h.diagnostics(background).some(item => item.code === 'xpath-short-values'));
    assert.strictEqual(h.result(background).gameVersion, GameVersion.Anno8);
  });

  test('does not inherit an active game version for files outside known mods', async () => {
    const h = harness(GameVersion.Anno8);
    await h.flush();
    const outside = h.document(GameVersion.Auto, '<ModOps>\n<ModOp Add="/Values" />\n</ModOps>', { outsideMod: true });
    await h.change(outside);
    await h.flush();
    assert.strictEqual(h.result(outside).gameVersion, GameVersion.Auto);
    assert.strictEqual(h.diagnostics(outside).length, 0);
  });

  test('uses document-specific line rules even when the XML is malformed', async () => {
    const h = harness(GameVersion.Anno8);
    await h.flush();
    const background = h.docs.get(GameVersion.Anno7)!;
    await h.change(background, '<ModOps>\n<ModOp GUID="190611"></Wrong>\n</ModOps>');
    await h.flush();
    assert.strictEqual(h.result(background).assets, undefined);
    assert.strictEqual(h.result(background).gameVersion, GameVersion.Anno7);
    assert.ok(h.diagnostics(background).some(item => item.code === 'game-buildings-with-maintenance'));
  });

  test('resolves registered virtual document contexts without changing the active game', async () => {
    const h = harness(GameVersion.Anno7);
    await h.flush();
    const virtual = h.document(GameVersion.Anno8, '<ModOps/>', { scheme: 'annodiff' });
    h.modContext.onCheckDocumentContext((document: any) => document === virtual
      ? new h.modContext.ModContext(document, GameVersion.Anno8) : undefined);
    assert.strictEqual(h.modContext.getForDocument(virtual).version, GameVersion.Anno8);
    assert.strictEqual((await h.ensure(virtual)).assets.gameVersion, GameVersion.Anno8);
    assert.strictEqual(h.modContext.getVersion(), GameVersion.Anno7);
  });

  test('refreshes cached background analysis when its mod version changes', async () => {
    const h = harness(GameVersion.Anno8);
    await h.flush();
    const background = h.docs.get(GameVersion.Anno7)!;
    await h.change(background);
    await h.flush();
    const before = h.result(background);
    const documentVersion = background.version;
    assert.strictEqual(before.assets.gameVersion, GameVersion.Anno7);

    await h.saveMetadata(GameVersion.Anno7, GameVersion.Anno8);
    await h.flush();

    assert.strictEqual(background.version, documentVersion);
    assert.notStrictEqual(h.result(background), before);
    assert.strictEqual(h.result(background).assets.gameVersion, GameVersion.Anno8);
    assert.ok(!h.diagnostics(background).some(item => item.code === 'game-buildings-with-maintenance'));
    assert.strictEqual(h.modContext.get().document, h.docs.get(GameVersion.Anno8));
  });

  test('saving background metadata does not replace the active game context', async () => {
    const h = harness(GameVersion.Anno7);
    await h.flush();
    await h.saveMetadata(GameVersion.Anno8, GameVersion.Anno8);
    await h.flush();
    assert.strictEqual(h.modContext.getVersion(), GameVersion.Anno7);
    assert.strictEqual(h.modContext.get().document, h.docs.get(GameVersion.Anno7));
    assert.strictEqual(h.result(h.docs.get(GameVersion.Anno8)).assets.gameVersion, GameVersion.Anno8);
  });
});
