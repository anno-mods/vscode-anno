/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { SymbolRegistry } from '../../data/symbols';
import { refreshCustomAssets } from '../../features/guidUtilsProvider';
import { AssetsDocument } from '../../anno/xml';
import { GameVersion } from '../../anno/gameVersion';
import * as staticDiagnostics from '../../languages/xml/diagnostics/issues';

suite('template support in the VS Code extension host', () => {
  test('provides registered completion and diagnostics for both games without an XML extension', async function () {
    this.timeout(20000);
    const extension = vscode.extensions.getExtension('JakobHarder.anno-modding-tools');
    assert.ok(extension, 'development extension must be installed in the test host');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-asset-integration-'));
    const config = vscode.workspace.getConfiguration('anno');
    const keys = ['117.gamePath', '1800.gamePath', 'liveModopAnalysis.validate', '1800.modsFolder', '117.modsFolder'];
    const original = keys.map(key => config.inspect(key)?.globalValue);
    try {
      await config.update('liveModopAnalysis.validate', false, vscode.ConfigurationTarget.Global);
      // A restored mod file plus default empty mods settings must not abort activation.
      await config.update('1800.modsFolder', '', vscode.ConfigurationTarget.Global);
      await config.update('117.modsFolder', '', vscode.ConfigurationTarget.Global);
      for (const game of [7, 8]) {
        const install = path.join(root, `game-${game}`);
        const base = path.join(install, game === 8 ? 'data/base/config/export' : 'data/config/export/main/asset');
        fs.mkdirSync(base, { recursive: true });
        fs.writeFileSync(path.join(base, 'assets.xml'), '<AssetList><Assets><Asset><Template>Text</Template><Values><Standard><GUID>15</GUID><Name>FixtureText</Name></Standard><Text/></Values></Asset><Asset><Template>Product</Template><Values><Standard><GUID>16</GUID><Name>FixtureProduct</Name></Standard><Product/></Values></Asset><Asset><Template>Factory</Template><Values><Standard><GUID>17</GUID><Name>FixtureFactory</Name></Standard><Factory/></Values></Asset></Assets></AssetList>');
        fs.writeFileSync(path.join(base, 'templates.xml'), '<Templates><Template><Name>Factory</Name><Properties><Standard/><Factory/></Properties></Template><Template><Name>Product</Name><Properties><Standard/><Product/></Properties></Template><Template><Name>Text</Name><Properties><Standard/><Text/></Properties></Template></Templates>');
        fs.writeFileSync(path.join(base, 'properties.xml'), '<Properties/>');
        fs.writeFileSync(path.join(base, game === 8 ? 'properties-meta.xml' : 'properties-toolone.xml'), `<Properties>
          <Property><Name>Standard</Name><ValueDefinition><Name>GUID</Name><DataType>Integer</DataType></ValueDefinition>
            <ValueDefinition><Name>Name</Name><DataType>String</DataType><Description>Asset label</Description></ValueDefinition></Property>
          <Property><Name>Factory</Name><ValueDefinition><Name>Enabled</Name><DataType>Boolean</DataType></ValueDefinition>
            <ValueDefinition><Name>Target</Name><DataType>Asset</DataType></ValueDefinition>
            <ValueDefinition><Name>ProductTarget</Name><DataType>Asset</DataType><NeededProperty>Product</NeededProperty></ValueDefinition>
            <ValueDefinition><Name>ProductTemplateTarget</Name><DataType>Asset</DataType><AllowedTemplates>Product</AllowedTemplates></ValueDefinition>
            <ValueDefinition><Name>Inputs</Name><DataType>Vector</DataType><Items><ValueDefinition><Name>Amount</Name><DataType>Integer</DataType></ValueDefinition></Items></ValueDefinition></Property>
          <Property><Name>Extra</Name><ValueDefinition><Name>Value</Name><DataType>String</DataType></ValueDefinition></Property>
          <Property><Name>Product</Name><ValueDefinition><Name>Price</Name><DataType>Integer</DataType></ValueDefinition></Property>
          <Property><Name>Text</Name><ValueDefinition><Name>LocaText</Name><DataType>String</DataType></ValueDefinition></Property>
        </Properties>`);
        const datasets = game === 8 ? path.join(install, 'data/base/config/game/datasets.xml') : path.join(base, 'datasets.xml');
        fs.mkdirSync(path.dirname(datasets), { recursive: true });
        fs.writeFileSync(datasets, '<DataSets/>');
        await config.update(game === 8 ? '117.gamePath' : '1800.gamePath', install, vscode.ConfigurationTarget.Global);
        const mod = path.join(root, `mod-${game}`);
        const filename = path.join(mod, game === 8 ? 'data/base/config/export/assets.xml' : 'data/config/export/main/asset/assets.xml');
        fs.mkdirSync(path.dirname(filename), { recursive: true });
        fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({ ModID: `asset-integration-${game}`, Anno: game }));
        fs.writeFileSync(path.join(path.dirname(filename), 'templates.xml'), '<ModOps><ModOp Type="add" Path="/Templates"><Template><Name>CustomProduct</Name><Properties><Standard/><Product/></Properties></Template></ModOp></ModOps>');
        const source = '<ModOps><Asset><Template>Factory</Template><Values><Standard><Name>\n  plain_words\n</Name></Standard><Factory><Enabled>\n  bad\n</Enabled><Target></Target><ProductTarget></ProductTarget><ProductTemplateTarget></ProductTemplateTarget><Inputs>garbage</Inputs></Factory><Extra/></Values></Asset></ModOps>';
        fs.writeFileSync(filename, source);
        let document = await vscode.workspace.openTextDocument(filename);
        document = await vscode.languages.setTextDocumentLanguage(document, 'anno-xml');
        await vscode.window.showTextDocument(document);
        await extension!.activate();
        assert.ok(extension!.isActive, 'extension must activate with an active mod and empty mods folder settings');
        const templateItems = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri, document.positionAt(source.indexOf('Factory')));
        assert.ok(templateItems?.items.some(item => (typeof item.label === 'string' ? item.label : item.label.label) === 'CustomProduct'), 'mod template patches must be evaluated into template suggestions');
        const cursor = document.positionAt(source.indexOf('bad'));
        const items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri, cursor);
        const labels = items!.items.map(item => typeof item.label === 'string' ? item.label : item.label.label);
        assert.ok(labels.includes('0') && labels.includes('1'), `Boolean completion for game ${game}`);
        const boolean = items!.items.find(item => item.label === '0')!;
        const range = boolean.range instanceof vscode.Range ? boolean.range : boolean.range?.replacing;
        assert.ok(range && range.start.line === cursor.line && range.end.line === cursor.line, 'value completion must use a single-line edit');
        assert.ok(!labels.includes('<New GUID>'), 'scalar fields must not receive GUID generation suggestions');
        const targetCursor = document.positionAt(source.indexOf('<Target>') + '<Target>'.length);
        const targetItems = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri, targetCursor);
        assert.ok(targetItems?.items.some(item => (typeof item.label === 'string' ? item.label : item.label.label) === 'FixtureText'), 'GUID completion must use the configured export for both games, including Text assets');
        const completeTag = (tag: string) => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri,
          document.positionAt(source.indexOf(`<${tag}>`) + tag.length + 2));
        for (const tag of ['ProductTarget', 'ProductTemplateTarget']) {
          const filtered = (await completeTag(tag))!.items;
          assert.ok(filtered.some(item => item.insertText === '16'), 'compatible products must be suggested');
          assert.ok(!filtered.some(item => item.insertText === '15' || item.insertText === '17'), 'unrelated vanilla assets must be omitted from restricted fields');
          assert.ok(filtered.some(item => item.command?.command === 'anno-modding-tools.searchAllAssets'), 'restricted references must retain the search-all escape hatch');
        }
        assert.strictEqual(vscode.workspace.getConfiguration('editor', { uri: document.uri, languageId: 'anno-xml' }).get('wordBasedSuggestions'), 'off');
        const textCursor = document.positionAt(source.indexOf('plain_words'));
        const textItems = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri, textCursor);
        assert.deepStrictEqual(textItems!.items, [], 'free-text values must have no fabricated or GUID suggestions');
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, textCursor);
        assert.ok(hovers?.some(hover => hover.contents.some(content => (typeof content === 'string' ? content : content.value).includes('String'))), 'scalar type information belongs in hover');
        const replaceDocument = async (text: string) => {
          const edit = new vscode.WorkspaceEdit();
          edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
          assert.ok(await vscode.workspace.applyEdit(edit));
        };
        const targetLabels = async () => {
          const result = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri, targetCursor);
          return result!.items.map(item => typeof item.label === 'string' ? item.label : item.label.label);
        };
        const extraAsset = '<Asset><Template>Factory</Template><Values><Standard><GUID>123</GUID><Name>TransientID</Name></Standard></Values></Asset>';
        await replaceDocument(source.replace('</ModOps>', extraAsset + '</ModOps>'));
        assert.ok((await targetLabels()).includes('TransientID'), 'new buffer GUIDs must appear');
        await replaceDocument(source.replace('</ModOps>', extraAsset.replace('123', '124').replace('TransientID', 'RenamedID') + '</ModOps>'));
        const renamed = await targetLabels();
        assert.ok(renamed.includes('RenamedID') && !renamed.includes('TransientID'), 'renamed GUIDs must replace old suggestions');
        await replaceDocument(source);
        assert.ok(!(await targetLabels()).includes('RenamedID'), 'removed buffer GUIDs must disappear');
        const customAsset = '<Asset><Template>CustomProduct</Template><Values><Standard><GUID>125</GUID><Name>FixtureCustomProduct</Name></Standard><Product/></Values></Asset>';
        await replaceDocument(source.replace('</ModOps>', customAsset + '</ModOps>'));
        for (const tag of ['ProductTarget', 'ProductTemplateTarget']) {
          const custom = (await completeTag(tag))!.items.find(item => item.insertText === '125');
          assert.ok(custom, 'mod-template assets must remain discoverable');
          if (tag === 'ProductTemplateTarget') { assert.ok(/mod-template|uncertain|cannot be proven/i.test(custom!.detail ?? ''), 'nominal mod-template fallback must be labelled'); }
        }
        await replaceDocument(source);
        let diagnostics: readonly vscode.Diagnostic[] = [];
        for (let attempt = 0; attempt < 30; attempt++) {
          diagnostics = vscode.languages.getDiagnostics(document.uri);
          if (diagnostics.some(item => item.code === 'asset-invalid-value') && diagnostics.some(item => item.code === 'asset-extra-property') && diagnostics.some(item => item.code === 'asset-container-text')) { break; }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.ok(diagnostics.some(item => item.code === 'asset-invalid-value' && item.severity === vscode.DiagnosticSeverity.Error), `invalid Boolean error for game ${game}`);
        assert.ok(diagnostics.some(item => item.code === 'asset-extra-property' && item.severity === vscode.DiagnosticSeverity.Warning), `extra property warning for game ${game}`);
        assert.ok(diagnostics.some(item => item.code === 'asset-container-text' && item.severity === vscode.DiagnosticSeverity.Error), `container text error for game ${game}`);
        const setting = game === 8 ? '117.gamePath' : '1800.gamePath';
        await config.update(setting, path.join(root, `missing-game-${game}`), vscode.ConfigurationTarget.Global);
        for (let attempt = 0; attempt < 40; attempt++) {
          diagnostics = vscode.languages.getDiagnostics(document.uri);
          if (diagnostics.some(item => item.code === 'asset-metadata-unavailable')) { break; }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.ok(diagnostics.some(item => item.code === 'asset-metadata-unavailable' && item.severity === vscode.DiagnosticSeverity.Warning), 'metadata failure must be visible');
        assert.ok(!diagnostics.some(item => item.code === 'asset-invalid-value'), 'unavailable metadata must not publish guessed semantic errors');
        const unavailableItems = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', document.uri, textCursor);
        assert.deepStrictEqual(unavailableItems!.items, [], 'unavailable metadata must not activate legacy GUID fallback');
        await config.update(setting, install, vscode.ConfigurationTarget.Global);
        for (let attempt = 0; attempt < 40; attempt++) {
          diagnostics = vscode.languages.getDiagnostics(document.uri);
          if (!diagnostics.some(item => item.code === 'asset-metadata-unavailable') && diagnostics.some(item => item.code === 'asset-invalid-value')) { break; }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        assert.ok(!diagnostics.some(item => item.code === 'asset-metadata-unavailable'), 'recovery must remove the unavailable warning');
        assert.ok(diagnostics.some(item => item.code === 'asset-invalid-value'), 'recovery must restore semantic validation');
      }
    } finally {
      for (let index = 0; index < keys.length; index++) { await config.update(keys[index], original[index], vscode.ConfigurationTarget.Global); }
      // Allow transient Windows directory/file-handle races while editor work settles.
      await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  test('indirect dependency GUIDs are available without leaking the other game', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-dependency-integration-'));
    const config = vscode.workspace.getConfiguration('anno');
    const keys = ['117.modsFolder', '117.gamePath'];
    const original = keys.map(key => config.inspect(key)?.globalValue);
    const prefix = path.basename(root);
    try {
      const make = (id: string, game: number, guid: string, dependencies: string[] = [], version = '1.0') => {
        const folder = path.join(root, `${game}-${id}`);
        const file = path.join(folder, game === 8 ? 'data/base/config/export/assets.xml' : 'data/config/export/main/asset/assets.xml');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(path.join(folder, 'modinfo.json'), JSON.stringify({ ModID: `${prefix}-${id}`, Anno: game, Version: version,
          Dependencies: { Require: dependencies.map(id => `${prefix}-${id}`) } }));
        fs.writeFileSync(file, `<ModOps><Asset><Template>Product</Template><Values><Standard><GUID>${guid}</GUID><Name>${id}</Name></Standard></Values></Asset></ModOps>`);
        return file;
      };
      const own = make('own', 8, '2100000101', ['middle']);
      make('middle', 8, '2100000102', ['leaf']);
      make('leaf', 8, '2100000103');
      make('leaf', 7, '2100000104', [], '99.0');
      await config.update('117.modsFolder', root, vscode.ConfigurationTarget.Global);
      await config.update('117.gamePath', '', vscode.ConfigurationTarget.Global);
      let document = await vscode.workspace.openTextDocument(own);
      document = await vscode.languages.setTextDocumentLanguage(document, 'anno-xml');
      await refreshCustomAssets(document);
      const symbols = SymbolRegistry.all(8, own);
      for (const guid of ['2100000101', '2100000102', '2100000103']) { assert.ok(symbols.has(guid), `missing ${guid}`); }
      assert.ok(!symbols.has('2100000104'), 'the newer 1800 copy must not replace the 117 dependency');
    } finally {
      for (let i = 0; i < keys.length; i++) { await config.update(keys[i], original[i], vscode.ConfigurationTarget.Global); }
      // Allow transient Windows directory/file-handle races while editor work settles.
      await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

});


suite('ordinary document diagnostics (#67)', () => {
  for (const language of ['markdown', 'plaintext']) {
    test(`does not report XML errors for ${language} content`, async () => {
      const document = await vscode.workspace.openTextDocument({ language, content: 'Just ordinary text, without an XML root.' });
      const assets = AssetsDocument.from(document.getText(), GameVersion.Anno8, document.fileName, false);
      assert.strictEqual(assets, undefined);
      // Even a startup scan must clear diagnostics for an unrelated document.
      staticDiagnostics.diagnosticsCollection.set(document.uri, [new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), 'stale')]);
      await staticDiagnostics.refresh({} as vscode.ExtensionContext, {
        version: document.version, document, gameVersion: GameVersion.Anno8, assets
      });
      assert.strictEqual(staticDiagnostics.diagnosticsCollection.get(document.uri)?.length ?? 0, 0);
    });
  }
});
