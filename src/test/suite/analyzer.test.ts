/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';

// Run the real analyzer and eligibility checks with isolated editor events and timers.
// No workspace settings are changed and no external validator is executed.
function harness(initial?: { file?: string, language?: string, scheme?: string, enabled?: boolean }) {
  const events = new Map<string, (event: any) => void>();
  const timers = new Map<number, () => unknown>();
  const settings = new Map<string, boolean>();
  const validated: any[] = [];
  const cleared: string[] = [];
  const staticResults: any[] = [];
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
    './decorations': { refresh() {} },
    './diagnostics': { clear() {}, refresh(_context: unknown, result: any) { staticResults.push(result.document); } },
    './diagnostics/life': { clear(uri: any) { cleared.push(uri.toString()); }, refresh(_context: unknown, document: any) { validated.push(document); } },
    '../../anno/xml': { AssetsDocument: { from() {} } },
    '../../editor': { ModContext: { getVersion: () => 7 } },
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
    doc, validated, cleared, staticResults, document,
    pending: () => timers.size,
    async flush() {
      const callbacks = [...timers.values()];
      timers.clear();
      await Promise.all(callbacks.map(callback => callback()));
      await Promise.resolve();
    },
    configure(target: typeof doc, enabled: boolean, notify = true) {
      settings.set(target.uri.toString(), enabled);
      if (notify) {
        events.get('configuration')!({ affectsConfiguration: (key: string, uri: any) =>
          key === 'anno.liveModopAnalysis.validate' && uri.toString() === target.uri.toString() });
      }
    },
    async save() { doc.version++; await events.get('save')!(doc); },
    activate(target: typeof doc) {
      vscode.window.activeTextEditor = { document: target };
      events.get('active')!(vscode.window.activeTextEditor);
    }
  };
}

suite('live validation setting', () => {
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

  for (const options of [{ file: 'README.md', language: 'markdown' }, { scheme: 'annoasset7' }]) {
    test(`does not validate ${options.file ?? options.scheme} on startup`, async () => {
      const h = harness(options);
      await h.flush();
      assert.deepStrictEqual(h.validated, []);
    });
  }
});
