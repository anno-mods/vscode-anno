/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as vm from 'vm';
import { createRequire } from 'module';

function harness() {
  class Position { constructor(public line: number, public character: number) {} }
  class Range { constructor(public start: Position, public end: Position) {} }
  class CompletionItem { constructor(public label: string, public kind: number) {} }
  const symbols = new Map([
    ['1', { guid: '1', name: 'Bread', template: 'Product' }],
    ['2', { guid: '2', name: 'Bakery', template: 'Factory', modName: 'MyMod' }],
    ['3', { guid: '3', template: 'UnknownModTemplate', modName: 'MyMod' }]
  ]);
  const edits: any[] = [];
  let sourcePath = '/game', gameVersion = 7;
  let onShow: (picker: any) => void = picker => { picker.selectedItems = [picker.items.find((item: any) => item.guid === '2')]; picker.accept(); };
  let pickerCount = 0, disposed = 0;
  let load: () => Promise<void> = async () => {};
  class Picker {
    items: any[] = [];
    selectedItems: any[] = [];
    private acceptListener = () => {};
    private hideListener = () => {};
    private changeListener = (_value: string) => {};
    onDidAccept(callback: () => void) { this.acceptListener = callback; return { dispose() {} }; }
    onDidHide(callback: () => void) { this.hideListener = callback; return { dispose() {} }; }
    onDidChangeValue(callback: (value: string) => void) { this.changeListener = callback; return { dispose() {} }; }
    search(value: string) { this.changeListener(value); }
    accept() { this.acceptListener(); }
    hide() { this.hideListener(); }
    show() { onShow(this); }
    dispose() { disposed++; }
  }
  const filename = require.resolve('../../languages/xml/searchAllAssets'), localRequire = createRequire(filename), exports: any = {};
  const mocks = {
    vscode: { Position, Range, CompletionItem, CompletionItemKind: { Event: 1 },
      window: { createQuickPick() { pickerCount++; return new Picker(); } },
      WorkspaceEdit: class { replace(uri: unknown, range: unknown, text: string) { edits.push({ uri, range, text }); } },
      workspace: { async applyEdit() { return true; } } },
    '../../data/symbols': { SymbolRegistry: { ensureLoaded: () => load(), all: () => symbols } },
    '../../editor/modContext': { getForDocument: () => ({ version: gameVersion }) },
    '../../editor': { getGamePath: () => sourcePath }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, require: (name: string) => name in mocks ? mocks[name as keyof typeof mocks] : localRequire(name) });
  const document = { source: '<Input>pref</Input>', isClosed: false, fileName: '/mod/assets.xml', uri: { fsPath: '/mod/assets.xml', scheme: 'file' },
    getText(range?: Range) { return range ? this.source.slice(range.start.character, range.end.character) : this.source; } };
  const start = document.source.indexOf('pref'), range = new Range(new Position(0, start), new Position(0, start + 4)), position = range.end;
  const editor = { document, selection: { isEmpty: false, start: range.start, end: range.end, active: range.end } };
  (mocks.vscode.window as any).activeTextEditor = editor;
  const completion = () => exports.createSearchAllCompletionItem(document, position, range, 2);
  return { exports, symbols, document, range, position, edits, completion, editor, setGameVersion(value: number) { gameVersion = value; },
    setShow(callback: (picker: any) => void) { onShow = callback; }, changeSource() { sourcePath = '/another-game'; },
    setLoader(value: () => Promise<void>) { load = value; },
    get pickerCount() { return pickerCount; }, get disposed() { return disposed; },
    async run(item = completion()) { await exports.searchAllAssets(item.command.arguments[0]); } };
}

suite('explicit all-assets search', () => {
  test('waits for the shared index and rechecks the target before opening the picker', async () => {
    for (const changed of [false, true]) {
      const h = harness();
      let complete!: () => void;
      h.setLoader(() => new Promise<void>(resolve => { complete = resolve; }));
      const pending = h.run();
      assert.strictEqual(h.pickerCount, 0);
      if (changed) { h.document.source += 'changed'; }
      complete();
      await pending;
      assert.strictEqual(h.pickerCount, changed ? 0 : 1);
      assert.strictEqual(h.edits.length, changed ? 0 : 1);
    }
  });
  test('keeps the original value until an asset is chosen and then replaces the captured value', async () => {
    const h = harness(), item = h.completion();
    assert.strictEqual(item.insertText, '');
    assert.strictEqual(item.range.start.character, h.position.character);
    assert.strictEqual(item.range.end.character, h.position.character);
    await h.run(item);
    assert.strictEqual(h.edits.length, 1);
    assert.strictEqual(h.edits[0].text, '2');
    assert.strictEqual(h.edits[0].range, h.range);
    assert.strictEqual(h.disposed, 1);
  });

  test('searches unrelated assets, exact GUIDs, templates and mods using bounded UI rows', () => {
    const h = harness();
    assert.deepStrictEqual(Array.from(h.exports.searchAssetRows(h.symbols, '2'), (row: any) => row.guid), ['2']);
    assert.deepStrictEqual(Array.from(h.exports.searchAssetRows(h.symbols, 'factory mymod'), (row: any) => row.guid), ['2']);
    assert.strictEqual(h.exports.searchAssetRows(h.symbols, '', 2).length, 2);
    assert.strictEqual(h.exports.searchAssetRows(h.symbols, '3')[0].label, '3');
  });

  test('never edits after cancellation, document changes, close, source changes or removed results', async () => {
    for (const scenario of ['cancel', 'change', 'close', 'source', 'remove']) {
      const h = harness();
      h.setShow(picker => {
        picker.search('2'); picker.selectedItems = [picker.items[0]];
        if (scenario === 'cancel') { picker.hide(); return; }
        if (scenario === 'change') { h.document.source += 'changed'; }
        if (scenario === 'close') { h.document.isClosed = true; }
        if (scenario === 'source') { h.changeSource(); }
        if (scenario === 'remove') { h.symbols.delete('2'); }
        picker.accept();
      });
      await h.run();
      assert.strictEqual(h.edits.length, 0, scenario);
      assert.strictEqual(h.disposed, 1, scenario);
    }
  });

  test('supports explicit palette insertion in unknown fields without falling back from stale keys', async () => {
    const h = harness();
    await h.exports.searchAllAssets();
    assert.strictEqual(h.edits[0].text, '2');
    assert.strictEqual(h.edits[0].range.start, h.range.start);
    const invalid = harness(); await invalid.exports.searchAllAssets('expired-target');
    assert.strictEqual(invalid.pickerCount, 0);
    const unknown = harness(); unknown.setGameVersion(0); await unknown.exports.searchAllAssets();
    assert.strictEqual(unknown.pickerCount, 0);
    const virtual = harness(); virtual.document.uri.scheme = 'untitled'; await virtual.exports.searchAllAssets();
    assert.strictEqual(virtual.pickerCount, 0);
  });

  test('does not open a picker for stale or closed completion targets', async () => {
    const stale = harness(), item = stale.completion(); stale.document.source += 'changed'; await stale.run(item);
    assert.strictEqual(stale.pickerCount, 0);
    const closed = harness(), closedItem = closed.completion(); closed.document.isClosed = true; await closed.run(closedItem);
    assert.strictEqual(closed.pickerCount, 0);
  });
});
