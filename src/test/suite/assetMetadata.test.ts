/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseAssetMetadata } from '../../data/assetMetadataModel';
import { runGameDataJob } from '../../data/gameDataWorkerClient';
import { createRequire } from 'module';
import * as vm from 'vm';
import { ModInfo } from '../../anno';
import { fieldAtPath } from '../../languages/xml/assetRules';

const sources = {
  templates: '<Templates><Group><Template><Name>Building</Name><Properties><Standard/><Factory/></Properties></Template></Group></Templates>',
  properties: `<Properties><Groups><Group><Property><Name>Factory</Name>
    <ValueDefinition><Name>Inputs</Name><DataType>Vector</DataType><Items>
      <ValueDefinition><Name>Product</Name><DataType>Asset</DataType><NeededProperty>Product</NeededProperty></ValueDefinition>
      <ValueDefinition><Name>Amount</Name><DataType>Integer</DataType><Min>0</Min><Max>10</Max><Description>Goods count</Description></ValueDefinition>
    </Items></ValueDefinition>
    <ValueDefinition><Name>Kind</Name><DataType>Choice</DataType><DataSet>Goods</DataSet></ValueDefinition>
    <ValueDefinition><Name>Nested</Name><DataType>AutoCreateAsset</DataType><AllowedTemplates>One;Two</AllowedTemplates></ValueDefinition>
  </Property></Group></Groups></Properties>`,
  datasets: '<DataSets><Group><DataSet><Name>Goods</Name><Items><Item><Name>Wood</Name></Item><Item><Name>Stone</Name></Item></Items></DataSet></Group></DataSets>',
  defaults: '<Properties><Groups><Group><DefaultValues><Factory><Kind>Wood</Kind></Factory></DefaultValues><DefaultContainerValues><Factory><Inputs><Amount>1</Amount></Inputs></Factory></DefaultContainerValues></Group></Groups></Properties>'
};

suite('asset metadata and persistent cache', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno metadata ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  test('adds shared fields for its own mod and URL dependencies without requiring installed dependency files', async () => {
    const metadata = parseAssetMetadata({
      templates: '<Templates><Template><Name>ConstructionCategory</Name><Properties><ConstructionCategory/></Properties></Template></Templates>',
      properties: '<Properties><Property><Name>ConstructionCategory</Name><ValueDefinition><Name>BuildingList</Name><DataType>Vector</DataType><Items><ValueDefinition><Name>Building</Name><DataType>Asset</DataType></ValueDefinition></Items></ValueDefinition></Property></Properties>'
    });
    let mod: ModInfo | undefined;
    const filename = require.resolve('../../data/assetMetadata'), localRequire = createRequire(filename);
    const exports = {} as typeof import('../../data/assetMetadata');
    const overrides: Record<string, unknown> = {
      vscode: { EventEmitter: class { event = () => ({ dispose() {} }); fire() {} } },
      '../editor': { getGamePath: () => root, isGamePathExtracted: () => true },
      '../editor/modContext': { getForDocument: () => ({ version: 7, modinfo: mod }) },
      './rda': { getDatabaseAsync: async () => ({ metadata }) }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, require: (name: string) => name in overrides ? overrides[name] : localRequire(name)
    }, { filename });
    const document: any = { uri: { fsPath: path.join(root, 'assets.xml') } };
    for (const configuration of [
      { ModID: 'shared-pools-and-definitions' },
      { ModID: 'consumer', ModDependencies: ['https://example.com/shared-pools-and-definitions.zip'] },
      { ModID: 'consumer', LoadAfterIds: ['shared-pools-and-definitions'] },
      { ModID: 'unrelated' }
    ]) {
      fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify(configuration));
      mod = ModInfo.read(root);
      const result = await exports.getAssetMetadata(document);
      assert.strictEqual(!!fieldAtPath(result!, 'ConstructionCategory', ['BuildingList', 'Item', 'Engineer']), configuration.ModID !== 'unrelated');
    }
    assert.strictEqual(fieldAtPath(metadata, 'ConstructionCategory', ['BuildingList', 'Item', 'Engineer']), undefined);
  });

  test('keeps property membership, nested field types, reference restrictions and defaults', () => {
    const metadata = parseAssetMetadata(sources);
    assert.deepStrictEqual(metadata.templates.get('Building')!.properties, ['Standard', 'Factory']);
    const fields = metadata.properties.get('Factory')!.fields;
    assert.strictEqual(fields[0].children[0].neededProperty, 'Product');
    assert.strictEqual(fields[0].children[1].min, 0);
    assert.strictEqual(fields[0].children[1].max, 10);
    assert.strictEqual(fields[0].children[1].defaultValue, '1');
    assert.strictEqual(fields[1].defaultValue, 'Wood');
    assert.deepStrictEqual(metadata.datasets.get(fields[1].dataSet!), ['Wood', 'Stone']);
    assert.deepStrictEqual(fields[2].allowedTemplates, ['One', 'Two']);
  });

  test('uses special structured defaults for suggestions without claiming a complete schema', () => {
    const metadata = parseAssetMetadata({
      ...sources,
      properties: '<Properties><Property><Name>Factory</Name><ValueDefinition><Name>Amount</Name><DataType>FloatOrPercental</DataType></ValueDefinition><ValueDefinition><Name>Declared</Name><DataType>Struct</DataType><Items><ValueDefinition><Name>Count</Name><DataType>Integer</DataType></ValueDefinition></Items></ValueDefinition></Property></Properties>',
      defaults: '<Properties><DefaultValues><Factory><Amount><Value>1</Value><Percental>0</Percental></Amount><Declared><Count>2</Count><Extra>3</Extra></Declared></Factory></DefaultValues></Properties>'
    });
    const fields = metadata.properties.get('Factory')!.fields;
    assert.strictEqual(fields[0].childrenComplete, false);
    assert.deepStrictEqual(fields[0].children.map(field => field.name), ['Value', 'Percental']);
    assert.strictEqual(fields[0].children[0].dataType, 'Unknown');
    assert.strictEqual(fields[0].children[0].defaultValue, '1');
    assert.strictEqual(fields[1].childrenComplete, undefined);
    assert.deepStrictEqual(fields[1].children.map(field => field.name), ['Count', 'Extra']);
    assert.strictEqual(fields[1].children[0].dataType, 'Integer');
    assert.strictEqual(fields[1].children[1].dataType, 'Unknown');
  });

  test('includes field declarations embedded in metadata container defaults without inferring strict types', () => {
    const metadata = parseAssetMetadata({
      templates: sources.templates,
      properties: '<Properties><Property><Name>Factory</Name><ValueDefinition><Name>Controls</Name><DataType>Vector</DataType><Items><ValueDefinition><Name>Label</Name><DataType>String</DataType></ValueDefinition></Items></ValueDefinition></Property><DefaultContainerValues><Factory><Controls><AvailableOnPlatform>PC</AvailableOnPlatform></Controls></Factory></DefaultContainerValues></Properties>'
    });
    const controls = metadata.properties.get('Factory')!.fields[0];
    assert.deepStrictEqual(controls.children.map(field => field.name), ['Label', 'AvailableOnPlatform']);
    assert.strictEqual(controls.children[1].dataType, 'Unknown');
    assert.strictEqual(controls.children[1].defaultValue, 'PC');
  });

  test('preserves a variable value type and its asset reference restriction', () => {
    const metadata = parseAssetMetadata({
      templates: sources.templates,
      properties: '<Properties><Property><Name>Factory</Name><ValueDefinition><Name>Owner</Name><DataType>Variable</DataType><VariableType>Asset</VariableType><NeededProperty>Participant</NeededProperty></ValueDefinition></Property></Properties>'
    });
    const owner = metadata.properties.get('Factory')!.fields[0];
    assert.strictEqual(owner.variableType, 'Asset');
    assert.strictEqual(owner.neededProperty, 'Participant');
  });

  test('checks configured sources without open editors and retries temporary metadata failures', async () => {
    const relative = 'data/base/config/export';
    fs.mkdirSync(path.join(root, relative), { recursive: true });
    fs.mkdirSync(path.join(root, 'data/base/config/game'), { recursive: true });
    for (const [name, xml] of [['templates.xml', sources.templates], ['properties-meta.xml', sources.properties], ['properties.xml', sources.defaults]]) {
      fs.writeFileSync(path.join(root, relative, name), xml);
    }
    fs.writeFileSync(path.join(root, 'data/base/config/game/datasets.xml'), sources.datasets);
    fs.writeFileSync(path.join(root, relative, 'assets.xml'), '<Assets/>');
    let fail = true, loads = 0, signatureChecks = 0, clock = 0, revision = 1;
    let configuredPath: string | undefined = root;
    const warnings: string[] = [];
    const filename = require.resolve('../../data/assetMetadata'), localRequire = createRequire(filename);
    const exports = {} as typeof import('../../data/assetMetadata');
    const disposable = () => ({ dispose() {} });
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
      exports, process, Date: { now: () => clock }, require: (name: string) => ({
        vscode: {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          EventEmitter: class { event = () => disposable(); fire() {} dispose() {} },
          workspace: {
            textDocuments: [], getConfiguration: () => ({ get: (setting: string) => setting === '117.gamePath' ? root : undefined }),
            onDidOpenTextDocument: disposable, onDidChangeConfiguration: disposable
          }
        },
        '../anno': { GameVersion: { Anno7: 7, Anno8: 8 }, ANNO8_ASSETS_PATH: relative, gameVersionName: () => 'Anno 117' },
        '../editor': { getGamePath: () => configuredPath, isGamePathExtracted: () => true },
        '../editor/modContext': { getForDocument: () => ({ version: 8 }) },
        './rda': { async getDatabaseAsync() {
          loads++;
          if (fail) { throw new Error('Native tool temporarily unavailable'); }
          return runGameDataJob({ type: 'database', version: 8, gamePath: root, storage: path.join(root, 'cache'),
            external: path.resolve(__dirname, '../../../external'), revision: String(revision), extracted: true });
        } },
        './rdaIndex': { archiveSignature: (file: string) => { signatureChecks++; return file + revision; } },
        '../utils/logger': { warn(message: string) { warnings.push(message); } }
      } as Record<string, unknown>)[name] ?? localRequire(name)
    }, { filename });
    const context = { globalStorageUri: { fsPath: path.join(root, 'cache') }, subscriptions: [] } as any;
    exports.activate(context);
    assert.ok(signatureChecks > 0, 'startup stats sources even without an XML editor');
    assert.strictEqual(loads, 0, 'startup checks do not extract or parse unused XML');
    const document = { uri: { fsPath: '/mod/assets.xml' } } as any;
    configuredPath = undefined;
    assert.strictEqual(await exports.getAssetMetadata(document), undefined);
    assert.match(exports.getAssetMetadataUnavailableReason(document)!, /Configure anno\.117\.gamePath/);
    assert.strictEqual(loads, 0, 'unconfigured sources do not try extraction');
    configuredPath = root;
    assert.strictEqual(await exports.getAssetMetadata(document), undefined);
    assert.match(exports.getAssetMetadataUnavailableReason(document)!, /Native tool temporarily unavailable/);
    const failedLoads = loads;
    for (let i = 0; i < 5; i++) { assert.strictEqual(await exports.getAssetMetadata(document), undefined); }
    assert.strictEqual(loads, failedLoads, 'failed extraction is not repeated on each keystroke');
    clock = 5000;
    assert.strictEqual(await exports.getAssetMetadata(document), undefined);
    assert.strictEqual(warnings.length, 1, 'unchanged failures are logged once per source revision');
    fail = false;
    clock = 14999;
    assert.strictEqual(await exports.getAssetMetadata(document), undefined, 'repeated failure backs off for ten seconds');
    clock = 15000;
    assert.ok((await exports.getAssetMetadata(document))!.templates.has('Building'));
    const afterRecovery = loads;
    await exports.getAssetMetadata(document);
    assert.strictEqual(loads, afterRecovery, 'successful loads are reused');
    exports.activate(context);
    await exports.getAssetMetadata(document);
    assert.strictEqual(loads, afterRecovery + 1, 'reactivation requests the shared database, whose worker reuses the snapshot');
    fail = true;
    revision++;
    assert.strictEqual(await exports.getAssetMetadata(document), undefined);
    const beforeChangedSource = loads;
    fail = false;
    revision++;
    assert.ok((await exports.getAssetMetadata(document))!.templates.has('Building'));
    assert.ok(loads > beforeChangedSource, 'source changes bypass the temporary failure backoff');
    fs.unlinkSync(path.join(root, relative, 'properties.xml'));
    revision++;
    assert.strictEqual(await exports.getAssetMetadata(document), undefined, 'defaults participate in metadata completeness');
    assert.match(exports.getAssetMetadataUnavailableReason(document)!, /properties\.xml/);
    fs.writeFileSync(path.join(root, relative, 'properties.xml'), sources.defaults);
    revision++;
    assert.ok((await exports.getAssetMetadata(document))!.templates.has('Building'), 'restoring the missing source recovers immediately');
  });
});
