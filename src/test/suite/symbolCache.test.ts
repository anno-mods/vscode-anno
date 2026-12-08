/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { writeGameData } from '../rdaFixture';
import { runGameDataJob } from '../../data/gameDataWorkerClient';
import { scanExcludeIgnores } from '../../data/workspaceScan';
import { GameVersion } from '../../anno/gameVersion';
import { parseAssetPatchTargets, parseAssetSymbols, readAssetSymbols } from '../../data/symbolIndex';

suite('persistent document-scoped symbols', async () => {
  let root: string;
  setup(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'anno-symbol-cache-'))); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  function xml(assets: { guid: string; template?: string; baseAsset?: string; name?: string }[]) {
    return '<AssetList>' + assets.map(asset => `<Asset>${asset.template ? `<Template>${asset.template}</Template>` : ''}${asset.baseAsset ? `<BaseAssetGUID>${asset.baseAsset}</BaseAssetGUID>` : ''}<Values><Standard><GUID>${asset.guid}</GUID>${asset.name ? `<Name>${asset.name}</Name>` : ''}</Standard></Values></Asset>`).join('') + '</AssetList>';
  }
  function harness(paths: Record<string, string>) {
    const filename = require.resolve('../../data/symbols'), localRequire = createRequire(filename);
    let parses = 0;
    let now = Date.now();
    const warnings: string[] = [];
    const requests: string[] = [];
    const mock = {
      './rda': { async getDatabaseAsync(version: number, filePath: string) {
        requests.push(filePath);
        const filename = paths[filePath], stat = fs.statSync(filename);
        const gamePath = path.join(path.dirname(filename), '.database-' + version);
        writeGameData(gamePath, version, fs.readFileSync(filename, 'utf8'));
        const result = await runGameDataJob<{ assets: any[]; cacheHit: boolean }>({ type: 'database', version, gamePath,
          storage: path.join(root, 'storage'), external: path.resolve(__dirname, '../../../external'), extracted: true,
          revision: JSON.stringify([version, filename, stat.size, stat.mtimeMs, stat.ctimeMs]) });
        if (!result.cacheHit) { parses++; }
        return result;
      },
        sourceRevision(_version: number, filePath: string) { try { const s = fs.statSync(paths[filePath]); return JSON.stringify([s.size, s.mtimeMs, s.ctimeMs]); } catch { return 'missing'; } } },
      './gameDataWorkerClient': { async runGameDataJob(job: any) { const result: any = await runGameDataJob(job); if (!result.cacheHit) { parses++; } return result; } },
      './symbolIndex': { parseAssetPatchTargets, parseAssetSymbols, readAssetSymbols(filename: string) { parses++; return readAssetSymbols(filename); } },
      '../anno': { GameVersion, gameVersionName: String },
      '../editor': {
        getGamePath: ({ filePath }: any) => paths[filePath] ? path.dirname(paths[filePath]) : undefined,
        hasGamePath: ({ filePath }: any) => !!paths[filePath]
      },
      '../editor/modContext': { getVersion: () => GameVersion.Anno8, get: () => ({ document: { fileName: 'active.xml' } }) },
      '../anno/xml': { ASSETS_FILENAME_PATTERN_STRICT: '**/assets*.xml', AssetsDocument: { from(text: string) {
        try { return { assets: Object.fromEntries(parseAssetSymbols(text).map(asset => [asset.guid, asset])) }; } catch { return undefined; }
      } } },
      '../utils/logger': { errorMessage() {}, warn(message: string) { warnings.push(message); }, log() {} }
    };
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, process, setImmediate, Date: { now: () => now }, require(name: string) {
      return name in mock ? mock[name as keyof typeof mock] : localRequire(name);
    } }, { filename });
    return { registry: exports.SymbolRegistry, requests, warnings, advance(ms: number) { now += ms; }, async ready(game = GameVersion.Anno8) { for (const filename of Object.keys(paths)) { await exports.SymbolRegistry.ensureLoaded(game, filename); } }, get parses() { return parses; } };
  }
  function data(folder: string, assets: Parameters<typeof xml>[0]) {
    const filename = path.join(root, folder, 'assets.xml');
    fs.mkdirSync(path.dirname(filename), { recursive: true }); fs.writeFileSync(filename, xml(assets));
    return filename;
  }

  test('retries failed symbol loads without repeating the same warning and recovers', async () => {
    const filename = path.join(root, 'game', 'assets.xml');
    fs.mkdirSync(path.dirname(filename));
    const h = harness({ 'a.xml': filename });
    await h.ready();
    assert.strictEqual(h.warnings.length, 1);
    h.advance(6000);
    await h.ready();
    assert.strictEqual(h.requests.length, 2);
    assert.strictEqual(h.warnings.length, 1);
    fs.writeFileSync(filename, xml([{ guid: '1', name: 'Recovered' }]));
    await h.ready();
    assert.strictEqual(h.registry.isVanillaLoaded(GameVersion.Anno8, 'a.xml'), true);
    fs.unlinkSync(filename);
    await h.ready();
    assert.strictEqual(h.warnings.length, 2, 'a new failure after recovery must be reported');
  });
  function mod(folder: string, game: GameVersion, id = folder) {
    const directory = path.join(root, folder); fs.mkdirSync(directory, { recursive: true });
    return { game, id, path: directory };
  }

  for (const game of [GameVersion.Anno7, GameVersion.Anno8]) {
    test(`game ${game} reports readiness only for successfully loaded sources`, async () => {
      const h = harness({ 'doc.xml': data('ready-' + game, [{ guid: '1' }]), 'broken.xml': path.join(root, 'missing', 'assets.xml') });
      assert.strictEqual(h.registry.isVanillaLoaded(game, 'doc.xml'), false);
      const loading = h.registry.ensureLoaded(game, 'doc.xml');
      assert.strictEqual(h.registry.isVanillaLoaded(game, 'doc.xml'), false);
      await loading;
      assert.strictEqual(h.registry.isVanillaLoaded(game, 'doc.xml'), true);
      await h.registry.ensureLoaded(game, 'broken.xml');
      assert.strictEqual(h.registry.isVanillaLoaded(game, 'broken.xml'), false);
      await h.registry.ensureLoaded(game, 'unconfigured.xml');
      assert.strictEqual(h.registry.isVanillaLoaded(game, 'unconfigured.xml'), false);
      h.registry.resetVanilla();
      assert.strictEqual(h.registry.isVanillaLoaded(game, 'doc.xml'), false);
    });

    test(`game ${game} caches full current exports across fresh sessions, including text/audio and unnamed assets`, async () => {
      const filename = data('game-' + game, [{ guid: '15', template: 'Text', name: 'CurrentText' }, { guid: '200001', template: 'Audio' }]);
      const paths = { 'doc.xml': filename }, cold = harness(paths);
    await cold.ready(game);
      assert.strictEqual(cold.registry.resolve('15', game, 'doc.xml').name, 'CurrentText');
      assert.strictEqual(cold.registry.resolve('200001', game, 'doc.xml').template, 'Audio');
      assert.strictEqual(cold.parses, 1);
      const warm = harness(paths);
    await warm.ready(game);
      assert.strictEqual(warm.registry.all(game, 'doc.xml').size, 2);
      assert.strictEqual(warm.parses, 0);
    });

    test(`game ${game} replaces per-file GUIDs and restores dependency/vanilla definitions`, async () => {
      const dep = mod('dependency-' + game, game), own = mod('own-' + game, game);
      const currentFile = path.join(own.path, 'assets.xml'), dependencyFile = path.join(dep.path, 'assets.xml');
      const vanilla = data('install-' + game, [{ guid: '1', template: 'Original' }]);
      const paths = { [currentFile]: vanilla, [dependencyFile]: vanilla };
      const h = harness(paths);
    await h.ready(game);
      fs.writeFileSync(dependencyFile, xml([{ guid: '1', template: 'Dependency' }]));
      fs.writeFileSync(currentFile, xml([{ guid: '1', template: 'Own' }, { guid: '3', baseAsset: '1' }]));
      h.registry.scanFolder(dep, undefined, currentFile); h.registry.scanFolder(own, undefined, currentFile);
      h.registry.setModContext(own, [dep], currentFile);
      assert.strictEqual(h.registry.resolve('3', game, currentFile).template, 'Own');
      h.registry.scanText(own, xml([{ guid: '2', template: 'Renamed' }, { guid: '3', baseAsset: '1' }]), currentFile);
      assert.strictEqual(h.registry.resolve('1', game, currentFile).template, 'Dependency');
      assert.strictEqual(h.registry.resolve('2', game, currentFile).template, 'Renamed');
      assert.strictEqual(h.registry.resolve('3', game, currentFile).template, 'Dependency', 'inherited template must refresh after override removal');
      h.registry.scanText(own, '<AssetList><Broken>', currentFile);
      assert.strictEqual(h.registry.resolve('2', game, currentFile).template, 'Renamed', 'incomplete edit keeps last valid overlay');
      h.registry.closeFile(currentFile);
      assert.strictEqual(h.registry.resolve('2', game, currentFile), undefined, 'discarded unsaved GUID disappears');
      assert.strictEqual(h.registry.resolve('1', game, currentFile).template, 'Own', 'saved file restored after close');
      h.registry.removeFile(currentFile);
      assert.strictEqual(h.registry.resolve('3', game, currentFile), undefined);
      assert.strictEqual(h.registry.resolve('1', game, currentFile).template, 'Dependency');
      fs.unlinkSync(dependencyFile); h.registry.removeFile(dependencyFile);
      assert.strictEqual(h.registry.resolve('1', game, currentFile).template, 'Original');
    });
  }

  for (const asynchronous of [false, true]) {
    test(`explicit mod roots under ignored ancestor names are scanned (${asynchronous ? 'async' : 'sync'})`, async () => {
      const folder = `tmp/mod-${asynchronous}`;
      const filename = data(folder, [{ guid: '7', name: 'Saved' }]);
      data(folder + '/build', [{ guid: '7', name: 'Generated' }]);
      const vanilla = data('vanilla', [{ guid: '1', name: 'Vanilla' }]);
      const own = mod(folder, GameVersion.Anno8);
      const h = harness({ [filename]: vanilla });
      await h.ready();
      if (asynchronous) { await h.registry.scanFolderAsync(own, undefined, filename); }
      else { h.registry.scanFolder(own, undefined, filename); }
      h.registry.setModContext(own, [], filename);
      assert.strictEqual(h.registry.resolve('7', GameVersion.Anno8, filename).name, 'Saved');
    });
  }

  test('background mod scans retain active overlays and skip generated duplicate definitions', async () => {
    const vanilla = data('vanilla', [{ guid: '1', name: 'Vanilla' }]), h = harness({ 'doc.xml': vanilla });
    await h.ready(GameVersion.Anno7);
    const own = mod('own', GameVersion.Anno7);
    const file = data('own', [{ guid: '2', name: 'Saved' }]);
    data('own/build', [{ guid: '2', name: 'Generated' }]);
    h.registry.scanText(own, xml([{ guid: '2', name: 'Unsaved' }]), file, 'doc.xml');
    let yielded = false;
    const tick = new Promise<void>(resolve => setImmediate(() => { yielded = true; resolve(); }));
    await Promise.all([h.registry.scanFolderAsync(own, undefined, 'doc.xml'), h.registry.scanFolderAsync(own, undefined, 'doc.xml'), tick]);
    assert.ok(yielded);
    assert.strictEqual(h.registry.resolve('2', GameVersion.Anno7, 'doc.xml').name, 'Unsaved');
    h.registry.closeFile(file);
    assert.strictEqual(h.registry.resolve('2', GameVersion.Anno7, 'doc.xml').name, 'Saved');
  });

  test('excluded wildcard folders stay excluded after disk updates and renames, but open buffers work', async () => {
    const h = harness({});
    const own = mod('mods/example', GameVersion.Anno8);
    const file = data('mods/example/cache', [{ guid: '77', name: 'Excluded' }]);
    const ignores = scanExcludeIgnores('mods/example', ['mods/*/cache']);
    await h.registry.scanFolderAsync(own, undefined, 'doc.xml', ignores);
    h.registry.setModContext(own, [], 'doc.xml');
    assert.strictEqual(h.registry.resolve('77', GameVersion.Anno8, 'doc.xml'), undefined);
    h.registry.refreshFile(file);
    assert.strictEqual(h.registry.resolve('77', GameVersion.Anno8, 'doc.xml'), undefined);
    const renamed = data('mods/example/cache/renamed', [{ guid: '78', name: 'Renamed' }]);
    h.registry.refreshFile(renamed);
    assert.strictEqual(h.registry.resolve('78', GameVersion.Anno8, 'doc.xml'), undefined);
    h.registry.scanText(own, xml([{ guid: '77', name: 'Open' }]), file, 'doc.xml');
    h.registry.refreshFile(file);
    assert.strictEqual(h.registry.resolve('77', GameVersion.Anno8, 'doc.xml').name, 'Open');
    h.registry.closeFile(file);
    assert.strictEqual(h.registry.resolve('77', GameVersion.Anno8, 'doc.xml'), undefined);
  });

  test('a changed export revision rebuilds the persistent index at startup', async () => {
    const filename = data('game', [{ guid: '1', template: 'Old' }]), paths = { 'doc.xml': filename };
    await harness(paths).ready();
    const previous = fs.statSync(filename);
    fs.writeFileSync(filename, xml([{ guid: '2', template: 'New' }]));
    // Windows can assign the same timestamp to same-size writes in one clock tick.
    fs.utimesSync(filename, previous.atime, new Date(previous.mtimeMs + 2000));
    const changed = harness(paths);
    await changed.ready();
    assert.strictEqual(changed.registry.resolve('1', GameVersion.Anno8, 'doc.xml'), undefined);
    assert.strictEqual(changed.registry.resolve('2', GameVersion.Anno8, 'doc.xml').template, 'New');
    assert.strictEqual(changed.parses, 1);
  });

  test('old pool-graph snapshots rebuild without retaining unused target lists', async () => {
    const filename = data('pool-cache', [{ guid: '1', template: 'AssetPool' }]), paths = { 'doc.xml': filename };
    await harness(paths).ready();
    const folder = path.join(root, 'storage', 'native-game-data');
    const cacheFile = path.join(folder, fs.readdirSync(folder)[0]);
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    cached.formatVersion = 2;
    cached.assets[0].poolTargets = ['15'];
    cached.assets[0].poolTargetsUncertain = true;
    fs.writeFileSync(cacheFile, JSON.stringify(cached));
    const current = harness(paths);
    await current.ready();
    const asset = current.registry.resolve('1', GameVersion.Anno8, 'doc.xml');
    assert.strictEqual(current.parses, 1, 'pool-graph caches must be invalidated once');
    assert.ok(!('poolTargets' in asset) && !('poolTargetsUncertain' in asset));
    const refreshed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.strictEqual(refreshed.formatVersion, 4);
    assert.ok(!('poolTargets' in refreshed.assets[0]) && !('poolTargetsUncertain' in refreshed.assets[0]));
    const warm = harness(paths);
    await warm.ready();
    warm.registry.all(GameVersion.Anno8, 'doc.xml');
    assert.strictEqual(warm.parses, 0, 'rebuilt headers must remain reusable');
  });

  test('source switching preserves independent warm registries and keeps games separate', async () => {
    const paths = { 'first.xml': data('first', [{ guid: '1', template: 'First' }]), 'second.xml': data('second', [{ guid: '1', template: 'Second' }]) };
    const h = harness(paths);
    await h.ready();
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, 'first.xml').template, 'First');
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, 'second.xml').template, 'Second');
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, 'first.xml').template, 'First');
    assert.strictEqual(h.parses, 2);
    await h.registry.ensureLoaded(GameVersion.Anno7, 'first.xml');
    h.registry.resolve('1', GameVersion.Anno7, 'first.xml');
    assert.strictEqual(h.parses, 3);
    assert.strictEqual(h.registry.resolve('1', GameVersion.Auto, 'first.xml').template, 'First');
  });

  test('renaming and saved disk refresh remove stale file contributions', async () => {
    const own = mod('own', GameVersion.Anno8), file = path.join(own.path, 'assets.xml'), renamed = path.join(own.path, 'assets_renamed.xml');
    const paths = { [file]: data('game', []), [renamed]: path.join(root, 'game/assets.xml') }, h = harness(paths);
    await h.ready();
    fs.writeFileSync(file, xml([{ guid: '1', template: 'Old' }])); h.registry.scanFolder(own, undefined, file);
    fs.renameSync(file, renamed); h.registry.removeFile(file); h.registry.refreshFile(renamed);
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, renamed).template, 'Old');
    fs.writeFileSync(renamed, xml([{ guid: '2', template: 'Changed' }])); h.registry.refreshFile(renamed);
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, renamed), undefined);
    assert.strictEqual(h.registry.resolve('2', GameVersion.Anno8, renamed).template, 'Changed');
  });

  test('reset refreshes inherited templates and preserves mod definitions', async () => {
    const own = mod('own', GameVersion.Anno8), file = path.join(own.path, 'assets.xml'), vanilla = data('game', [{ guid: '1', template: 'Old' }]);
    const h = harness({ [file]: vanilla });
    await h.ready();
    h.registry.scanText(own, xml([{ guid: '2', baseAsset: '1' }]), file);
    assert.strictEqual(h.registry.resolve('2', GameVersion.Anno8, file).template, 'Old');
    fs.writeFileSync(vanilla, xml([{ guid: '1', template: 'Updated' }])); h.registry.resetVanilla();
    await h.ready();
    assert.strictEqual(h.registry.resolve('2', GameVersion.Anno8, file).template, 'Updated');
  });

  test('missing initial data can recover without a restart and cyclic base chains terminate', async () => {
    const paths: Record<string, string> = {}, h = harness(paths);
    await h.ready();
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, 'doc.xml'), undefined);
    paths['doc.xml'] = data('game', [{ guid: '1', baseAsset: '2' }, { guid: '2', baseAsset: '1' }]);
    await h.ready();
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, 'doc.xml').template, undefined);
  });



  test('symbol events and cached views ignore ordinary value-only edits', async () => {
    const own = mod('no-op', GameVersion.Anno8), file = path.join(own.path, 'assets.xml');
    const h = harness({ [file]: data('game', [{ guid: '15', template: 'Text' }]) });
    await h.ready();
    const source = '<ModOps><Asset><Template>Factory</Template><Values><Standard><GUID>1</GUID><Name>Factory</Name></Standard><Factory><Amount>1</Amount></Factory></Values></Asset></ModOps>';
    h.registry.scanText(own, source, file);
    const view = h.registry.all(GameVersion.Anno8, file);
    let changes = 0;
    const subscription = h.registry.onDidChangeSymbols(() => changes++);
    h.registry.scanText(own, source.replace('<Amount>1', '<Amount>2'), file);
    assert.strictEqual(changes, 0);
    assert.strictEqual(h.registry.all(GameVersion.Anno8, file), view);
    h.registry.scanText(own, source.replace('<GUID>1', '<GUID>2'), file);
    assert.strictEqual(changes, 1);
    subscription.dispose();
  });

  test('structural GUID patches mark capabilities uncertain without inventing assets', async () => {
    const own = mod('patched', GameVersion.Anno8), file = path.join(own.path, 'assets.xml');
    const h = harness({ [file]: data('game', [{ guid: '1', template: 'Factory' }, { guid: '2', template: 'Product' }]) });
    await h.ready();
    h.registry.scanText(own, '<ModOps><ModOp GUID="1" Add="/"><Product/></ModOp><ModOp Remove="@2/Product"/><ModOp Type="add" Path="//Asset[Values/Standard/GUID=\'999\']/Values"/></ModOps>', file);
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, file).capabilitiesUncertain, true);
    assert.strictEqual(h.registry.resolve('2', GameVersion.Anno8, file).capabilitiesUncertain, true);
    assert.strictEqual(h.registry.resolve('999', GameVersion.Anno8, file), undefined);
    h.registry.scanText(own, '<ModOps/>', file);
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, file).capabilitiesUncertain, undefined);
  });

  test('ordinary scalar and nested-field patches leave property capabilities known', async () => {
    const patches = [
      '<ModOp GUID="1" Type="replace" Path="/Values/Factory/Amount"><Amount>2</Amount></ModOp>',
      '<ModOp GUID="1" Add="/Factory"><Amount>2</Amount></ModOp>',
      '<ModOp Merge="@1/Factory/Inputs/Item[Ingredient=\'2\']"><Amount>2</Amount></ModOp>',
      '<ModOp GUID="1" Property="Factory" Add="/Inputs"><Item><Amount>2</Amount></Item></ModOp>',
      '<ModOp GUID="1" Type="remove" Path="/Values/Factory/Amount"/>',
      '<ModOp GUID="1" Merge="/Standard"><Name>Renamed</Name></ModOp>',
      '<ModOp GUID="1" Merge="/"><Standard><Name>Renamed</Name></Standard></ModOp>',
      '<ModOp GUID="1" Type="merge" Path="/"><Values><Standard><Name>Renamed</Name></Standard></Values></ModOp>',
      '<ModOp Type="replace" Path="//Asset[Values/Standard/GUID=\'1\']/Values/Factory/Amount"><Amount>2</Amount></ModOp>'
    ];
    for (const patch of patches) { assert.deepStrictEqual(parseAssetPatchTargets('<ModOps>' + patch + '</ModOps>'), [], patch); }
  });

  test('capability-changing structure and uncertain selectors retain exact target flags', async () => {
    const patches = [
      '<ModOp GUID="1" Add="/"><InfoTip/></ModOp>',
      '<ModOp GUID="1" Type="merge" Path="/"><Values><InfoTip/></Values></ModOp>',
      '<ModOp GUID="1" Remove="/Factory"/>',
      '<ModOp GUID="1" Replace="/Factory"><InfoTip/></ModOp>',
      '<ModOp GUID="1" Append="/Factory"><InfoTip/></ModOp>',
      '<ModOp GUID="1" Property="Factory" Remove="/"/>',
      '<ModOp GUID="1" Type="replace" Path="/Template"><Template>InfoTip</Template></ModOp>',
      '<ModOp GUID="1" Type="remove" Path="/BaseAssetGUID"/>',
      '<ModOp GUID="1" Type="add" Path="/Values/*"><InfoTip/></ModOp>',
      '<ModOp GUID="1" Type="remove" Path="//Factory"/>',
      '<ModOp GUID="1" Replace="/Factory/Amount/.."><InfoTip/></ModOp>',
      '<ModOp GUID="1" Type="replace" Path="/Values/Standard/GUID"><GUID>2</GUID></ModOp>'
    ];
    for (const patch of patches) { assert.deepStrictEqual(parseAssetPatchTargets('<ModOps>' + patch + '</ModOps>'), ['1'], patch); }
    assert.deepStrictEqual(parseAssetPatchTargets('<ModOps><ModOp Type="remove" Path="//Asset[Values/Standard/GUID=\'1\' or Template=\'Factory\']/Values/Factory"/></ModOps>'), [], 'OR selector does not identify a single target');
    assert.deepStrictEqual(parseAssetPatchTargets('<ModOps><ModOp Type="remove" Path="//Asset[Values/Standard/GUID=\'1\']/Values/Factory"/></ModOps>'), ['1']);
    assert.deepStrictEqual(parseAssetPatchTargets('<ModOps><ModOp Type="remove" Path="//Asset/Values/Factory[Standard/GUID=\'1\']"/></ModOps>'), [], 'a nested field predicate does not identify the owning asset');
  });

  test('scalar patch edits retain symbol snapshots while structural edits invalidate them', async () => {
    const own = mod('patch-events', GameVersion.Anno8), file = path.join(own.path, 'assets.xml');
    const h = harness({ [file]: data('game', [{ guid: '1', template: 'Factory' }]) });
    await h.ready();
    const source = '<ModOps><ModOp GUID="1" Merge="/Factory"><Amount>1</Amount></ModOp></ModOps>';
    h.registry.scanText(own, source, file);
    const view = h.registry.all(GameVersion.Anno8, file);
    assert.strictEqual(view.get('1').capabilitiesUncertain, undefined);
    h.registry.scanText(own, source.replace('<Amount>1', '<Amount>2'), file);
    assert.strictEqual(h.registry.all(GameVersion.Anno8, file), view);
    h.registry.scanText(own, '<ModOps><ModOp GUID="1" Add="/"><InfoTip/></ModOp></ModOps>', file);
    assert.notStrictEqual(h.registry.all(GameVersion.Anno8, file), view);
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, file).capabilitiesUncertain, true);
    h.registry.scanText(own, source, file);
    assert.strictEqual(h.registry.resolve('1', GameVersion.Anno8, file).capabilitiesUncertain, undefined);
  });

  test('concurrent consumers share one load and cancelling a waiter keeps shared work alive', async () => {
    const h = harness({ 'doc.xml': data('shared-worker', [{ guid: '1', template: 'Product' }]) });
    let cancel: (() => void) | undefined, disposed = false;
    const token = { isCancellationRequested: false, onCancellationRequested(listener: () => void) {
      cancel = listener; return { dispose() { disposed = true; } };
    } };
    const cancelled = h.registry.ensureLoaded(GameVersion.Anno8, 'doc.xml', token);
    const other = h.registry.ensureLoaded(GameVersion.Anno8, 'doc.xml');
    assert.strictEqual(h.requests.length, 1, 'only one extraction/indexing request per source');
    token.isCancellationRequested = true; cancel!(); await cancelled;
    assert.ok(disposed);
    await other;
    assert.strictEqual(h.registry.all(GameVersion.Anno8, 'doc.xml').size, 1);
    assert.strictEqual(h.parses, 1);
  });

  test('vanilla templates stay at their native baseline while mod assets use active bases', async () => {
    const own = mod('baseline-mod', GameVersion.Anno8), file = path.join(own.path, 'assets.xml');
    const vanilla = data('baseline-game', [{ guid: '1', template: 'Factory' }, { guid: '2', baseAsset: '1' }, { guid: '4', baseAsset: '5' }, { guid: '5', baseAsset: '4' }]);
    const h = harness({ [file]: vanilla }); await h.ready();
    h.registry.scanText(own, xml([{ guid: '1', template: 'Product' }, { guid: '3', baseAsset: '1' }, { guid: '4', template: 'Product' }]), file);
    assert.strictEqual(h.registry.resolve('2', GameVersion.Anno8, file).template, 'Factory');
    assert.strictEqual(h.registry.resolve('3', GameVersion.Anno8, file).template, 'Product');
    const baseline = h.registry.all(GameVersion.Anno8, file).get('2');
    assert.strictEqual(baseline.templateResolved, true);
    assert.strictEqual(h.registry.resolve('5', GameVersion.Anno8, file).template, undefined, 'native unresolved cycles are not reinterpreted through mods');
  });

  test('streaming index decodes escaped headers and nested assets without retaining full XML trees', async () => {
    const filename = data('game', [{ guid: '1', template: 'Text', name: 'A &amp; B' }, { guid: '2', template: 'Audio' }]);
    const assets = readAssetSymbols(filename);
    assert.strictEqual(assets[0].name, 'A & B'); assert.strictEqual(assets[1].guid, '2');
  });
});
