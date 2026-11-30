/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

// Run the real analyzer and eligibility checks with isolated editor events and timers.
// No workspace settings are changed and no external validator is executed.
function harness(initial?: { file?: string, language?: string, scheme?: string, enabled?: boolean },
  discover: (folder?: string, prioritize?: boolean) => Promise<void> = async () => {}) {
  const events = new Map<string, (event: any) => void>();
  const timers = new Map<number, () => unknown>();
  const settings = new Map<string, boolean>();
  const validated: any[] = [];
  const cleared: string[] = [];
  const staticResults: any[] = [];
  const decorated: any[] = [];
  const staticCleared: string[] = [];
  const patchContexts: boolean[] = [];
  let nextTimer = 0;
  const clock = {
    setTimeout(callback: () => unknown) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout(id: number) { timers.delete(id); }
  };
  const subscribe = (name: string) => (callback: (event: any) => void) => {
    events.set(name, callback);
    return { dispose() { events.delete(name); } };
  };
  const documents: any[] = [];
  const vscode = {
    commands: { executeCommand(_command: string, _key: string, value: boolean) { patchContexts.push(value); } },
    EventEmitter: class {
      private listeners: ((value: unknown) => void)[] = [];
      event = (callback: (value: unknown) => void) => {
        this.listeners.push(callback);
        return { dispose() {} };
      };
      fire(value: unknown) { this.listeners.forEach(callback => callback(value)); }
    },
    window: {
      activeTextEditor: undefined as any,
      onDidChangeActiveTextEditor: subscribe('active')
    },
    workspace: {
      textDocuments: documents,
      getWorkspaceFolder: () => ({ uri: { fsPath: '/workspace' } }),
      getConfiguration(_section: string, uri: any) {
        return { get: () => settings.get(uri.toString()) };
      },
      onDidChangeTextDocument: subscribe('change'),
      onDidSaveTextDocument: subscribe('save'),
      onDidRenameFiles: subscribe('rename'),
      onDidDeleteFiles: subscribe('delete'),
      onDidCloseTextDocument: subscribe('close'),
      onDidChangeConfiguration: subscribe('configuration')
    }
  };
  function load(filename: string, overrides: Record<string, unknown>) {
    const exports = {};
    const localRequire = createRequire(filename);
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, ...clock,
      require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
    }, { filename });
    return exports;
  }
  const formats = load(require.resolve('../../editor/formats'), {
    vscode, '../anno/xml': { ASSETS_FILENAME_PATTERN: '**/assets*.xml' }
  });
  const analyzer = load(require.resolve('../../languages/xml/analyzer'), {
    vscode,
    '../../editor': { getModsFolder: () => undefined },
    '../../data/modRegistry': { ModRegistry: { useAsync: discover } },
    './decorations': { refresh(editor: any) { decorated.push(editor.document); } },
    './diagnostics': { clear(uri: any) { staticCleared.push(uri.toString()); }, refresh(_context: unknown, result: any) { staticResults.push(result.document); } },
    './diagnostics/life': { clear(uri: any) { cleared.push(uri.toString()); }, refresh(_context: unknown, document: any) { validated.push(document); } },
    '../../anno/xml': { AssetsDocument: { from() {} } },
    '../../editor/modContext': { getForDocument: () => ({ version: 7 }) },
    '../../editor/formats': formats
  }) as typeof import('../../languages/xml/analyzer');
  function document(options: typeof initial = {}) {
    const file = path.resolve(options?.file ?? 'assets.xml');
    const scheme = options?.scheme ?? 'file';
    const uri = { fsPath: file, scheme, toString: () => `${scheme}:${file}` };
    const doc = { uri, fileName: file, languageId: options?.language ?? 'anno-xml',
      version: 1, lineCount: 1, getText: () => '<ModOps/>', lineAt: () => ({ text: '<ModOps/>' }) };
    documents.push(doc);
    if (options?.enabled !== undefined) {
      settings.set(uri.toString(), options.enabled);
    }
    return doc;
  }
  const doc = document(initial);
  vscode.window.activeTextEditor = { document: doc };
  analyzer.activate({ subscriptions: [] } as any);
  return {
    doc, validated, cleared, staticCleared, staticResults, decorated, document, patchContexts,
    pending: () => timers.size,
    async flush() {
      const callbacks = [...timers.values()];
      timers.clear();
      await Promise.all(callbacks.map(callback => callback()));
      await Promise.resolve();
    },
    configurationChanged(setting: string, target = doc) {
      events.get('configuration')!({ affectsConfiguration: (key: string, uri: any) =>
        (setting === key || setting.startsWith(key + '.')) && uri.toString() === target.uri.toString() });
    },
    configure(target: typeof doc, enabled: boolean, notify = true) {
      settings.set(target.uri.toString(), enabled);
      if (notify) {
        events.get('configuration')!({ affectsConfiguration: (key: string, uri: any) =>
          ('anno.liveModopAnalysis.validate' === key || 'anno.liveModopAnalysis.validate'.startsWith(key + '.'))
            && uri.toString() === target.uri.toString() });
      }
    },
    async save() { doc.version++; await events.get('save')!(doc); },
    async saveWithoutChanges() { await events.get('save')!(doc); },
    async change(target: typeof doc) {
      target.version++;
      await events.get('change')!({ document: target });
    },
    activate(target?: typeof doc) {
      vscode.window.activeTextEditor = target ? { document: target } : undefined;
      events.get('active')!(vscode.window.activeTextEditor);
    }
  };
}

suite('live validation setting', () => {
  test('waits for workspace dependency discovery when modsFolder is unset', async () => {
    let finish!: () => void;
    const discovery = new Promise<void>(resolve => { finish = resolve; });
    const scans: unknown[][] = [];
    const h = harness(undefined, async (folder, prioritize) => {
      scans.push([folder, prioritize]);
      if (folder) { await discovery; }
    });
    await h.flush();
    assert.deepStrictEqual(scans, [['/workspace', true], [undefined, undefined]]);
    assert.deepStrictEqual(h.validated, []);
    finish();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepStrictEqual(h.validated, [h.doc]);
  });

  test('validates eligible files by default', async () => {
    const h = harness();
    await h.flush();
    assert.deepStrictEqual(h.validated, [h.doc]);
  });

  test('does not validate when disabled, while static diagnostics still run', async () => {
    const h = harness({ enabled: false });
    await h.flush();
    assert.deepStrictEqual(h.validated, []);
    assert.deepStrictEqual(h.staticResults, [h.doc]);
    await h.save();
    await h.flush();
    assert.deepStrictEqual(h.validated, []);
    assert.strictEqual(h.staticResults.length, 2);
  });

  test('does not validate disabled documents when switching editors', async () => {
    const h = harness();
    await h.flush();
    const disabled = h.document({ file: 'other/assets.xml', enabled: false });
    h.activate(disabled);
    await h.flush();
    assert.deepStrictEqual(h.validated, [h.doc]);
  });

  test('rechecks eligibility before executing queued validation', async () => {
    const h = harness();
    // Change the setting without delivering the configuration event.
    h.configure(h.doc, false, false);
    await h.flush();
    assert.deepStrictEqual(h.validated, []);
  });

  test('cancels queued validation when disabled', async () => {
    const h = harness();
    h.configure(h.doc, false);
    assert.strictEqual(h.pending(), 0);
    await h.flush();
    assert.deepStrictEqual(h.validated, []);
  });

  test('clears old results and validates again when re-enabled without editing', async () => {
    const h = harness();
    await h.flush();
    h.configure(h.doc, false);
    assert.ok(h.cleared.includes(h.doc.uri.toString()));
    h.configure(h.doc, true);
    await h.flush();
    assert.deepStrictEqual(h.validated, [h.doc, h.doc]);
  });

  test('respects resource-specific settings', async () => {
    const h = harness({ enabled: false });
    await h.flush();
    const enabled = h.document({ file: 'other/assets.xml', enabled: true });
    h.activate(enabled);
    await h.flush();
    assert.deepStrictEqual(h.validated, [enabled]);
  });

  for (const options of [{ file: 'README.md', language: 'markdown' }, { file: 'notes.txt', language: 'plaintext' }]) {
    test(`does not run live XML validation for ${options.file} on startup, switch, edit or save (#67)`, async () => {
      const h = harness(options);
      await h.flush();
      const patch = h.document({ file: 'mod/assets.xml' });
      h.activate(patch);
      await h.flush();
      h.activate(h.doc);
      await h.change(h.doc);
      await h.save();
      await h.flush();
      assert.deepStrictEqual(h.validated, [patch]);
      assert.strictEqual(h.patchContexts[h.patchContexts.length - 1], false);
    });
  }

  for (const options of [{ file: 'README.md', language: 'markdown' }, { scheme: 'annoasset7' }]) {
    test(`does not validate ${options.file ?? options.scheme} on startup`, async () => {
      const h = harness(options);
      await h.flush();
      assert.deepStrictEqual(h.validated, []);
    });
  }
});

suite('XML document changes', () => {
  test('refreshes decorations when activating a cached background document without reparsing', async () => {
    const h = harness();
    await h.flush();
    const background = h.document({ file: 'background/assets.xml' });
    await h.change(background);
    await h.flush();
    const scans = h.staticResults.length;
    h.decorated.length = 0;

    h.activate(background);
    await h.flush();

    assert.deepStrictEqual(h.decorated, [background]);
    assert.strictEqual(h.staticResults.length, scans);
  });

  test('refreshes annotations for a new editor showing an already analyzed document', async () => {
    const h = harness();
    await h.flush();
    const scans = h.staticResults.length;
    h.decorated.length = 0;
    h.activate(h.doc);
    await h.flush();
    assert.deepStrictEqual(h.decorated, [h.doc]);
    assert.strictEqual(h.staticResults.length, scans);
  });

  test('revalidates an unchanged main patch after editing another patch', async () => {
    const h = harness();
    await h.flush();
    const version = h.doc.version;
    const included = h.document({ file: 'assets_part.xml' });
    h.activate(included);
    await h.flush();
    await h.change(included);
    await h.flush();
    h.activate(h.doc);
    await h.flush();

    assert.strictEqual(h.doc.version, version);
    assert.deepStrictEqual(h.validated, [h.doc, included, h.doc]);
  });

  test('revalidates on save even when the document version is unchanged', async () => {
    const h = harness();
    await h.flush();
    await h.saveWithoutChanges();
    await h.flush();
    assert.deepStrictEqual(h.validated, [h.doc, h.doc]);
  });

  for (const setting of ['anno.1800.gamePath', 'anno.1800.modsFolder', 'anno.rdaFolder', 'anno.modsFolder', 'anno.117.gamePath',
    'anno.117.modsFolder', 'anno.liveModopAnalysis.warningThreshold']) {
    test(`refreshes live validation when ${setting} changes without editing`, async () => {
      const h = harness();
      await h.flush();
      h.cleared.length = 0;
      h.configurationChanged(setting);
      assert.ok(h.cleared.includes(h.doc.uri.toString()));
      await h.flush();
      assert.deepStrictEqual(h.validated, [h.doc, h.doc]);
    });
  }

  test('analyzes a background XML edit without clearing the active XML document', async () => {
    const h = harness();
    await h.flush();
    const active = h.document({ file: 'other/assets.xml' });
    h.activate(active);
    await h.flush();
    h.cleared.length = 0;
    h.decorated.length = 0;

    await h.change(h.doc);
    await h.flush();

    assert.deepStrictEqual(h.staticResults, [h.doc, active, h.doc]);
    assert.deepStrictEqual(h.cleared, [h.doc.uri.toString()]);
    assert.deepStrictEqual(h.decorated, []);
    assert.deepStrictEqual(h.validated, [h.doc, active]);
  });

  test('analyzes background XML while an unrelated text document is active', async () => {
    const h = harness({ file: 'README.md', language: 'markdown' });
    await h.flush();
    const background = h.document({ file: 'mod/assets.xml' });
    h.staticResults.length = 0;
    h.cleared.length = 0;
    h.decorated.length = 0;

    await h.change(background);
    await h.flush();

    assert.deepStrictEqual(h.staticResults, [background]);
    assert.deepStrictEqual(h.cleared, [background.uri.toString()]);
    assert.deepStrictEqual(h.decorated, []);
  });

  test('analyzes XML edits without an active editor', async () => {
    const h = harness();
    await h.flush();
    h.activate();
    h.staticResults.length = 0;
    h.cleared.length = 0;
    h.decorated.length = 0;

    await h.change(h.doc);
    await h.flush();

    assert.deepStrictEqual(h.staticResults, [h.doc]);
    assert.deepStrictEqual(h.cleared, [h.doc.uri.toString()]);
    assert.deepStrictEqual(h.decorated, []);
  });

  test('continues to analyze and decorate foreground XML edits', async () => {
    const h = harness();
    await h.flush();
    h.decorated.length = 0;
    h.cleared.length = 0;
    await h.change(h.doc);
    await h.flush();

    assert.deepStrictEqual(h.staticResults, [h.doc, h.doc]);
    assert.deepStrictEqual(h.cleared, [h.doc.uri.toString()]);
    assert.deepStrictEqual(h.decorated, [h.doc]);
    assert.deepStrictEqual(h.validated, [h.doc]);
  });

  test('ignores non-XML background edits', async () => {
    const h = harness();
    await h.flush();
    const background = h.document({ file: 'README.md', language: 'markdown' });
    h.staticResults.length = 0;
    h.cleared.length = 0;

    await h.change(background);
    await h.flush();

    assert.deepStrictEqual(h.staticResults, []);
    assert.deepStrictEqual(h.cleared, [background.uri.toString()]);
  });
});

suite('patch eligibility changes', () => {
  for (const root of ['', '<Assets/>']) {
    test(`clears existing diagnostics when the patch root becomes ${JSON.stringify(root)}`, async () => {
      const h = harness();
      await h.flush();
      h.cleared.length = 0;
      const scans = h.staticResults.length;
      h.doc.getText = () => root;
      h.doc.lineAt = () => ({ text: root });
      await h.change(h.doc);
      await h.flush();

      assert.deepStrictEqual(h.staticCleared, [h.doc.uri.toString()]);
      assert.deepStrictEqual(h.cleared, [h.doc.uri.toString()]);
      assert.strictEqual(h.staticResults.length, scans);
      assert.strictEqual(h.patchContexts[h.patchContexts.length - 1], false);

      // Returning to a patch at the same version must not reuse the cleared parse.
      h.doc.getText = () => '<ModOps/>';
      h.doc.lineAt = () => ({ text: '<ModOps/>' });
      h.activate(h.doc);
      await h.flush();
      assert.strictEqual(h.staticResults.length, scans + 1);
      assert.strictEqual(h.patchContexts[h.patchContexts.length - 1], true);
    });
  }

  test('clears diagnostics and cancels pending work for an ineligible background document', async () => {
    const h = harness();
    await h.flush();
    const background = h.document({ file: 'background/assets.xml' });
    await h.change(background);
    const scans = h.staticResults.length;
    h.cleared.length = 0;
    h.patchContexts.length = 0;
    background.lineAt = () => ({ text: '<Assets/>' });
    background.getText = () => '<Assets/>';
    await h.change(background);
    await h.flush();

    assert.deepStrictEqual(h.staticCleared, [background.uri.toString()]);
    assert.deepStrictEqual(h.cleared, [background.uri.toString()]);
    assert.strictEqual(h.staticResults.length, scans);
    assert.deepStrictEqual(h.patchContexts, []);
  });

  test('resets patch commands when switching to a non-patch editor or closing the editor', async () => {
    const h = harness();
    await h.flush();
    const other = h.document({ file: 'other.xml', language: 'xml' });
    h.activate(other);
    assert.strictEqual(h.patchContexts[h.patchContexts.length - 1], false);
    h.activate(h.doc);
    assert.strictEqual(h.patchContexts[h.patchContexts.length - 1], true);
    h.activate();
    assert.strictEqual(h.patchContexts[h.patchContexts.length - 1], false);
  });
});
