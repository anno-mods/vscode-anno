/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';
import type { AssetMetadata } from '../../data/assetMetadata';

const metadata: AssetMetadata = { templates: new Map([['Test', { name: 'Test', properties: ['Test'] }]]),
  properties: new Map([['Test', { name: 'Test', fields: [{ name: 'Amount', dataType: 'Integer', children: [] }] }]]), datasets: new Map() };

function harness() {
  const events = new Map<string, ((value: any) => unknown)[]>();
  const timers = new Map<number, () => unknown>();
  const publications = new Map<string, any[]>();
  const requests: string[] = [];
  const warnings: string[] = [];
  let timerId = 0;
  const subscribe = (name: string) => (callback: (value: any) => unknown) => {
    events.set(name, [...events.get(name) ?? [], callback]); return { dispose() {} };
  };
  const emit = (name: string, value: any) => { for (const callback of events.get(name) ?? []) { callback(value); } };
  function document(name: string, gamePath: string, game = 8) {
    const fileName = `/mods/${name}/assets.xml`;
    return { fileName, gamePath, game, version: 1, isClosed: false, languageId: 'anno-xml',
      source: '<ModOps><Asset><Template>Test</Template><Values><Test><Amount>wrong</Amount></Test></Values></Asset></ModOps>',
      uri: { scheme: 'file', fsPath: fileName, toString: () => fileName }, getText() { return this.source; },
      positionAt(offset: number) { return { line: 0, character: offset }; } };
  }
  const docs = [document('first', '/game-a'), document('second', '/game-a'), document('other', '/game-b')];
  class Range { constructor(public start: unknown, public end: unknown) {} }
  const vscode = { Range,
    Diagnostic: class { constructor(public range: unknown, public message: string, public severity: number) {} },
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    languages: { createDiagnosticCollection: () => ({ set(uri: any, items: any[]) { publications.set(uri.toString(), items); },
      delete(uri: any) { publications.delete(uri.toString()); }, dispose() {} }) },
    workspace: { textDocuments: docs, onDidOpenTextDocument: subscribe('open'), onDidChangeTextDocument: subscribe('change'),
      onDidCloseTextDocument: subscribe('close'), onDidDeleteFiles: subscribe('delete'), onDidRenameFiles: subscribe('rename'),
      onDidSaveTextDocument: subscribe('save'), onDidChangeConfiguration: subscribe('configuration') }
  };
  const contextModule = { getForDocument: (doc: any) => ({ version: doc.game }) };
  const SymbolRegistry = { ensureLoaded: async () => {}, resolve: () => undefined };
  function load(relative: string, overrides: Record<string, unknown>) {
    const filename = require.resolve(relative), localRequire = createRequire(filename), exports = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports,
      require: (name: string) => name in overrides ? overrides[name] : localRequire(name),
      setTimeout(callback: () => unknown) { timers.set(++timerId, callback); return timerId; },
      clearTimeout(id: number) { timers.delete(id); }
    }, { filename });
    return exports as any;
  }
  const context = load('../../languages/xml/assetContext', { '../../editor/modContext': contextModule, '../../data/symbols': { SymbolRegistry } });
  let loader: (document: any) => Promise<AssetMetadata | undefined> = async () => metadata;
  const validation = load('../../languages/xml/assetValidation', {
    vscode, './assetContext': context, '../../editor/modContext': contextModule, '../../anno': { GameVersion: { Auto: 0 } },
    '../../editor': { getGamePath: (options: any) => docs.find(doc => doc.fileName === options.filePath)?.gamePath },
    '../../data/symbols': { SymbolRegistry }, '../../utils/logger': { warn: (message: string) => warnings.push(message) },
    '../../data/assetMetadata': { getAssetMetadata: (doc: any) => { requests.push(doc.fileName); return loader(doc); },
      getAssetMetadataUnavailableReason: () => 'Configure anno.117.gamePath or check the metadata files.', onDidChangeMetadata: subscribe('metadata') }
  });
  const extension = { subscriptions: [] as any[] };
  validation.activate(extension);
  const settle = async () => { for (let i = 0; i < 8; i++) { await Promise.resolve(); } };
  return { docs, requests, publications, warnings, events, timers,
    setLoader(value: typeof loader) { loader = value; },
    emit, settle,
    async flush() {
      const pending = [...timers.keys()];
      for (const id of pending) {
        const callback = timers.get(id); if (!callback) { continue; }
        timers.delete(id); callback();
      }
      await settle();
    },
    dispose() { extension.subscriptions.forEach(disposable => disposable.dispose()); }
  };
}

suite('asset validation lifecycle', () => {
  test('publishes the original game-path warning immediately on ModOps without loading metadata or duplicating template warnings', async () => {
    const h = harness();
    for (const [index, game] of [5, 7, 8].entries()) {
      const doc = h.docs[index];
      doc.gamePath = ''; doc.game = game;
      doc.source = '<?xml version="1.0"?>\n\n<!-- header -->\n<ModOps>\n</ModOps>';
      h.emit('change', { document: doc });
      const warnings = h.publications.get(doc.fileName)!;
      const setting = `anno.${game === 5 ? '2070' : game === 7 ? '1800' : '117'}.gamePath`;
      assert.strictEqual(warnings.length, 1);
      assert.strictEqual(warnings[0].code, setting);
      assert.strictEqual(warnings[0].message, `Path \`${setting}\` is not configured. Please check your settings.`);
      assert.deepStrictEqual(warnings[0].range.start, { line: 0, character: doc.source.indexOf('<ModOps>') });
      assert.deepStrictEqual(warnings[0].range.end, { line: 0, character: doc.source.indexOf('<ModOps>') + 8 });
    }
    assert.strictEqual(h.requests.length, 0);
    h.dispose();
  });

  test('refreshes metadata for same-source documents without reloading another installation', async () => {
    const h = harness();
    await h.flush();
    assert.strictEqual(h.publications.size, 3);
    h.requests.length = 0;
    h.emit('metadata', h.docs[0]);
    assert.strictEqual(h.publications.has(h.docs[0].fileName), false);
    assert.strictEqual(h.publications.has(h.docs[1].fileName), false);
    assert.strictEqual(h.publications.has(h.docs[2].fileName), true);
    await h.flush();
    assert.deepStrictEqual(h.requests.sort(), [h.docs[0].fileName, h.docs[1].fileName]);
    h.dispose();
  });

  test('does not schedule itself repeatedly when loading emits a metadata event', async () => {
    const h = harness();
    const loaded = new Set<string>();
    h.setLoader(async doc => {
      if (!loaded.has(doc.gamePath)) { loaded.add(doc.gamePath); h.emit('metadata', doc); }
      return metadata;
    });
    await h.flush();
    await h.flush();
    await h.flush();
    assert.strictEqual(h.publications.size, 3);
    assert.strictEqual(h.timers.size, 0);
    assert.strictEqual(h.requests.length, 3);
    h.dispose();
  });

  test('discards in-flight results after close or game-path changes', async () => {
    const h = harness();
    const pending: ((value: AssetMetadata) => void)[] = [];
    h.setLoader(() => new Promise(resolve => pending.push(resolve)));
    await h.flush();
    h.docs[0].isClosed = true;
    h.emit('close', h.docs[0]);
    h.docs[1].gamePath = '/replacement-game';
    h.emit('configuration', { affectsConfiguration: (name: string) => name === 'anno.117.gamePath' });
    pending.forEach(resolve => resolve(metadata));
    await h.settle();
    assert.strictEqual(h.publications.size, 0, 'old metadata cannot publish after invalidation');
    h.setLoader(async () => metadata);
    await h.flush();
    assert.strictEqual(h.publications.has(h.docs[0].fileName), false);
    assert.strictEqual(h.publications.size, 2);
    h.dispose();
  });

  test('catches metadata failures and still publishes XML syntax diagnostics', async () => {
    const h = harness();
    h.docs[0].source = '<ModOps><Broken></ModOps>';
    h.setLoader(async () => { throw new Error('unreadable game data'); });
    await h.flush();
    assert.ok(h.warnings.length > 0);
    assert.ok(h.publications.get(h.docs[0].fileName)!.some(item => item.code === 'xml-syntax'));
    const diagnostics = h.publications.get(h.docs[0].fileName)!;
    assert.strictEqual(diagnostics.filter(item => item.code === 'asset-metadata-unavailable').length, 1);
    assert.ok(diagnostics.some(item => item.code === 'asset-metadata-unavailable' && item.severity === 1));
    assert.ok(!diagnostics.some(item => item.code === 'asset-invalid-value'));
    h.setLoader(async () => metadata);
    h.emit('change', { document: h.docs[0] });
    await h.flush();
    assert.ok(!h.publications.get(h.docs[0].fileName)!.some(item => item.code === 'asset-metadata-unavailable'));
    h.dispose();
  });

  test('clears unavailable warnings when a source recovers for matching open documents', async () => {
    const h = harness();
    h.setLoader(async () => undefined);
    await h.flush();
    for (const doc of h.docs) {
      assert.strictEqual(h.publications.get(doc.fileName)!.filter(item => item.code === 'asset-metadata-unavailable').length, 1);
    }
    h.setLoader(async () => metadata);
    h.emit('metadata', h.docs[0]);
    await h.flush();
    for (const doc of h.docs.slice(0, 2)) {
      assert.ok(!h.publications.get(doc.fileName)!.some(item => item.code === 'asset-metadata-unavailable'));
      assert.ok(h.publications.get(doc.fileName)!.some(item => item.code === 'asset-invalid-value'));
    }
    assert.ok(h.publications.get(h.docs[2].fileName)!.some(item => item.code === 'asset-metadata-unavailable'), 'unrelated source warning remains');
    h.dispose();
  });
});
