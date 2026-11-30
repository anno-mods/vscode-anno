/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runGameDataJob } from '../../data/gameDataWorkerClient';
import { parseAssetMetadata, serializeMetadata } from '../../data/assetMetadataModel';
import type { AssetMetadata } from '../../data/assetMetadataModel';
import { prepareVanillaAssets } from '../../data/vanillaTemplateBaseline';
import { parseAssetSymbols } from '../../data/symbolIndex';
import { nativeGameDataAvailable, readGameFileSync, archiveTargetsAvailable, resolveGameTarget } from '../../tools/nativeGameData';
import { runToolSync } from '../../tools/runtime';
import { writeRda, writeGameData } from '../rdaFixture';
import * as annomod from '../../tools/annomod';
import type { GameTarget } from '../../tools/gameTarget';
import type { IAsset } from '../../anno/xml';

const external = path.resolve(__dirname, '../../../external');
suite('native game database', () => {
  for (const [version, backend] of [[7, 'native'], [8, 'native'], [7, 'javascript'], [8, 'javascript']] as const) {
    (backend === 'javascript' || nativeGameDataAvailable(external, version) ? test : test.skip)(`${version} ${backend}: combined symbols and metadata match, cache and invalidate`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-database-'));
      try {
        const base = version === 8 ? 'data/base/config/export' : 'data/config/export/main/asset';
        const sources = {
          assets: '<Assets><Asset><Template>Building</Template><Values><Object/><Standard><GUID>1</GUID><Name>A &amp; B</Name></Standard></Values></Asset><Asset><BaseAssetGUID>1</BaseAssetGUID><Values><Standard><GUID>2</GUID></Standard><Object/></Values></Asset></Assets>',
          templates: '<Templates><Template><Name>Building</Name><Properties><Object/><Standard/></Properties></Template></Templates>',
          properties: '<Properties><Property><Name>Object</Name><ValueDefinition><Name>Count</Name><DataType>Int</DataType><Description>One\r\nTwo</Description><Min>-0</Min><AllowEmpty>1</AllowEmpty></ValueDefinition></Property></Properties>',
          defaults: '<Properties><DefaultValues><Object><Count>3</Count><Missing><Child>yes</Child></Missing></Object></DefaultValues></Properties>',
          datasets: '<DataSets><DataSet><Name>Choices</Name><Items><Item><Name>A</Name></Item></Items></DataSet></DataSets>'
        };
        const files: Record<string, string> = { assets: `${base}/assets.xml`, templates: `${base}/templates.xml`,
          properties: `${base}/${version === 8 ? 'properties-meta.xml' : 'properties-toolone.xml'}`, defaults: `${base}/properties.xml`,
          datasets: version === 8 ? 'data/base/config/game/datasets.xml' : `${base}/datasets.xml` };
        for (const [key, text] of Object.entries(sources)) {
          const file = path.join(root, files[key]); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
        }
        const job = { type: 'database' as const, version, gamePath: root, storage: path.join(root, 'storage'), external: backend === 'native' ? external : path.join(root, 'missing-tools'), revision: '1', extracted: true };
        type Database = { assets: IAsset[]; metadata: AssetMetadata };
        const first = runGameDataJob<Database>(job);
        assert.strictEqual(first, runGameDataJob(job), 'concurrent consumers share a process');
        const database = await first;
        const expectedAssets = JSON.parse(JSON.stringify(parseAssetSymbols(sources.assets)));
        prepareVanillaAssets(expectedAssets);
        assert.deepStrictEqual(database.assets, expectedAssets);
        assert.strictEqual(database.assets[1].template, 'Building');
        assert.ok(database.assets.every(asset => asset.templateResolved === true));
        const cacheDirectory = path.join(job.storage, 'native-game-data');
        const cacheFile = path.join(cacheDirectory, fs.readdirSync(cacheDirectory)[0]);
        const oldSnapshot = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        oldSnapshot.formatVersion = 2;
        oldSnapshot.assets = parseAssetSymbols(sources.assets);
        fs.writeFileSync(cacheFile, JSON.stringify(oldSnapshot));
        const rebuilt = await runGameDataJob<Database>(job);
        assert.strictEqual(rebuilt.assets[1].template, 'Building', 'old unresolved snapshots rebuild');
        assert.ok(rebuilt.assets.every(asset => asset.templateResolved));
        for (const corrupt of [
          (snapshot: any) => { snapshot.metadata.properties[0][1].fields[0].children = null; },
          (snapshot: any) => { snapshot.metadata.templates[0][1].properties = null; },
          (snapshot: any) => { snapshot.metadata.datasets[0][1] = [42]; }
        ]) {
          const snapshot = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); corrupt(snapshot);
          fs.writeFileSync(cacheFile, JSON.stringify(snapshot));
          assert.strictEqual((await runGameDataJob<Database>(job)).metadata.properties.get('Object')!.fields[0].name, 'Count');
        }

        assert.strictEqual(database.assets[0].properties, database.assets[1].properties);
        assert.deepStrictEqual(serializeMetadata(database.metadata), JSON.parse(JSON.stringify(serializeMetadata(parseAssetMetadata(sources)))));
        fs.writeFileSync(path.join(root, files.assets), sources.assets.replace('A &amp; B', 'Changed'));
        assert.strictEqual((await runGameDataJob<Database>(job)).assets[0].name, 'A & B', 'unchanged revision reuses the snapshot');
        assert.strictEqual((await runGameDataJob<Database>({ ...job, revision: '2' })).assets[0].name, 'Changed');
        for (const file of fs.readdirSync(path.join(job.storage, 'native-game-data'))) { fs.writeFileSync(path.join(job.storage, 'native-game-data', file), '{broken'); }
        assert.strictEqual((await runGameDataJob<Database>({ ...job, revision: '2' })).assets[0].name, 'Changed', 'corrupt cache rebuilds');
        const read = runToolSync(external, 'annomod', ['read', '--source', root, files.assets], { encoding: 'utf8' });
        assert.ok(read.includes('Changed'));
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
  }
  for (const version of [7, 8]) {
    (archiveTargetsAvailable(external, version) ? test : test.skip)(`${version}: archive targets validate, diff and show without extracting XML`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-archive-target-'));
      try {
        const relative = version === 8 ? 'data/base/config/export/assets.xml' : 'data/config/export/main/asset/assets.xml';
        const gamePath = path.join(root, 'game'), storage = path.join(root, 'cache');
        const base = path.join(gamePath, version === 8 ? 'config.rda' : 'data0.rda');
        const assets = '<Assets><Asset><Values><Standard><GUID>123</GUID><Name>base</Name></Standard><Product><Price>42</Price></Product></Values></Asset></Assets>';
        writeRda(base, { [relative]: assets }, 7);
        const patchArchive = path.join(gamePath, version === 8 ? 'zz_patchfiles_20.rda' : 'data20.rda');
        writeRda(patchArchive, { [relative]: assets.replace('>42<', '>50<') }, 7);
        const target = await runGameDataJob<GameTarget>({ type: 'target', version, gamePath, storage, external, relative, extracted: false });
        assert.deepStrictEqual(target, { source: gamePath, path: relative });
        assert.deepStrictEqual(resolveGameTarget(external, version, gamePath, relative, storage), target);
        const mod = path.join(root, 'mod'), patch = path.join(mod, 'assets.xml');
        fs.mkdirSync(mod); fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({ ModID: 'archive-target', Anno: version }));
        const content = '<ModOps><ModOp Type="replace" GUID="123" Path="/Values/Product/Price"><Price>99</Price></ModOp></ModOps>';
        fs.writeFileSync(patch, content);
        annomod.init(relative => path.resolve(external, '..', relative));
        assert.deepStrictEqual((await annomod.fetchIssuesAsync(target, mod, patch, 'assets.xml', content, undefined))
          .filter(issue => issue.time === undefined), []);
        const diff = annomod.diff(target, content, patch, mod, undefined);
        assert.ok(diff.original.includes('<Price>50</Price>'));
        assert.ok(diff.patched.includes('<Price>99</Price>'));
        assert.ok(annomod.show('123', target, version).includes('<Price>50</Price>'));
        fs.unlinkSync(patchArchive);
        assert.ok(annomod.show('123', target, version).includes('<Price>42</Price>'), 'references follow the current archive set');
        assert.throws(() => resolveGameTarget(external, version, gamePath, relative + '.missing', storage), /does not contain/);
        assert.ok(!fs.existsSync(path.join(storage, 'game-files')), 'archive targets never populate the extraction cache');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
  }

  for (const version of [7, 8]) {
    (nativeGameDataAvailable(external, version) ? test : test.skip)(`${version}: completion database needs no extracted assets XML; patch workflows read it on demand`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-lazy-assets-'));
      try {
        const base = version === 8 ? 'data/base/config/export' : 'data/config/export/main/asset';
        const assets = '<Assets><Asset><Template>Product</Template><Values><Standard><GUID>123</GUID><Name>Product</Name></Standard><Product><Price>42</Price></Product></Values></Asset></Assets>';
        const source = path.join(root, 'extracted');
        writeGameData(source, version, assets);
        const localization = version === 8 ? 'data/base/config/gui/texts_english.xml' : 'data/config/gui/texts_english.xml';
        fs.mkdirSync(path.dirname(path.join(source, localization)), { recursive: true });
        fs.writeFileSync(path.join(source, localization), '<TextExport><Texts><Text><GUID>123</GUID><Text>Product</Text></Text></Texts></TextExport>');
        const files: Record<string, Buffer> = {};
        const collect = (directory: string) => {
          for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) { collect(file); }
            else { files[path.relative(source, file).replace(/\\/g, '/')] = fs.readFileSync(file); }
          }
        };
        collect(source);
        const gamePath = path.join(root, 'game');
        writeRda(path.join(gamePath, version === 8 ? 'config.rda' : 'data10.rda'), files, 7);
        const storage = path.join(root, 'cache');
        const job = { type: 'database' as const, version, gamePath, storage, external, revision: '1', extracted: false };
        const first = await runGameDataJob<{ assets: IAsset[]; cacheHit: boolean }>(job);
        assert.strictEqual(first.assets[0].guid, '123');
        assert.strictEqual(first.cacheHit, false);
        assert.strictEqual((await runGameDataJob<{ cacheHit: boolean }>(job)).cacheHit, true);
        assert.ok(!fs.existsSync(path.join(storage, 'game-files')), 'cold and warm index loads must not extract assets.xml');
        const target = readGameFileSync(external, version, gamePath, `${base}/assets.xml`, storage);
        assert.strictEqual(fs.readFileSync(target, 'utf8'), assets);
        const mod = path.join(root, 'mod'), patch = path.join(mod, 'assets.xml');
        fs.mkdirSync(mod); fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({ ModID: 'lazy-assets', Anno: version }));
        const content = '<ModOps><ModOp Type="replace" GUID="123" Path="/Values/Product/Price"><Price>99</Price></ModOp></ModOps>';
        fs.writeFileSync(patch, content);
        annomod.init(relative => path.resolve(external, '..', relative));
        assert.deepStrictEqual((await annomod.fetchIssuesAsync(target, mod, patch, 'assets.xml', content, undefined))
          .filter(issue => issue.time === undefined), []);
        const diff = annomod.diff(target, content, patch, mod, undefined);
        assert.ok(diff.original.includes('<Price>42</Price>'));
        assert.ok(diff.patched.includes('<Price>99</Price>'));
        assert.ok(annomod.show('123', target, version).includes('<Price>42</Price>'));
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
  }

  for (const version of [7, 8]) {
    (nativeGameDataAvailable(external, version) ? test : test.skip)(`${version}: reads archive bytes through the worker and invalidates extracted files`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-native-file-'));
      try {
        const relative = version === 8 ? 'data/base/config/export/assets.xml' : 'data/config/export/main/asset/assets.xml';
        const gamePath = path.join(root, 'game'); fs.mkdirSync(gamePath);
        const archive = path.join(gamePath, version === 8 ? 'config.rda' : 'data10.rda');
        const pack = (text: string) => writeRda(archive, { [relative]: text }, 7);
        const job = { type: 'file' as const, version, gamePath, relative, external, storage: path.join(root, 'storage'), extracted: false };
        pack('<Assets>original</Assets>');
        const first = await runGameDataJob<string>(job);
        assert.strictEqual(fs.readFileSync(first, 'utf8'), '<Assets>original</Assets>');
        // Locate the generation without depending on either game's relative path depth.
        const directory = path.join(job.storage, 'game-files', path.relative(path.join(job.storage, 'game-files'), first).split(path.sep)[0]);
        const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
        fs.utimesSync(directory, old, old);
        assert.strictEqual(await runGameDataJob(job), first);
        assert.ok(fs.statSync(directory).mtimeMs > old.getTime(), 'cache hits renew the eviction age');
        pack('<Assets>replacement</Assets>');
        const second = await runGameDataJob<string>(job);
        assert.notStrictEqual(second, first);
        assert.strictEqual(fs.readFileSync(second, 'utf8'), '<Assets>replacement</Assets>');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
  }
  for (const version of [7, 8]) {
    (nativeGameDataAvailable(external, version) ? test : test.skip)(`${version}: sync and worker reads share a binary cache isolated by installation and archive revision`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-file-cache-'));
      try {
        const storage = path.join(root, 'cache'), first = path.join(root, 'first'), second = path.join(root, 'second');
        const relative = version === 8 ? 'data/base/config/export/assets.xml' : 'data/config/export/main/asset/assets.xml';
        const name = version === 8 ? 'config.rda' : 'data10.rda';
        const payload = Buffer.from([0, 10, 13, 255, 128, 1]);
        writeRda(path.join(first, 'maindata', name), { [relative]: payload }, 3);
        writeRda(path.join(second, 'maindata', name), { [relative]: 'second installation' }, 7);
        const sync = readGameFileSync(external, version, first, relative, storage);
        const asyncTarget = await runGameDataJob<string>({ type: 'file', relative, version, gamePath: first, storage, external, extracted: false });
        assert.strictEqual(sync, asyncTarget); assert.deepStrictEqual(fs.readFileSync(sync), payload);
        const other = readGameFileSync(external, version, second, relative, storage);
        assert.notStrictEqual(other, sync); assert.strictEqual(fs.readFileSync(other, 'utf8'), 'second installation');
        const patch = path.join(first, 'maindata', version === 8 ? 'zz_patchfiles_20.rda' : 'data20.rda');
        writeRda(patch, { [relative]: 'patched' }, 7);
        const patched = readGameFileSync(external, version, first, relative, storage);
        assert.notStrictEqual(patched, sync); assert.strictEqual(fs.readFileSync(patched, 'utf8'), 'patched');
        fs.unlinkSync(patch);
        assert.strictEqual(readGameFileSync(external, version, first, relative, storage), sync);
        for (const invalid of ['../escape.xml', '/absolute.xml', 'C:\\drive.xml', 'data/../../escape', 'data/zero\0.xml']) {
          assert.throws(() => readGameFileSync(external, version, first, invalid, storage), /Invalid game data path/);
        }
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
  }
  test('failed native stdout is never retained as a cached game file', async function () {
    if (process.platform === 'win32' || !nativeGameDataAvailable(external, 8)) { this.skip(); }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-failed-read-'));
    try {
      const tools = path.join(root, 'tools'), source = path.join(root, 'source'), storage = path.join(root, 'cache');
      fs.mkdirSync(tools); const relative = 'data/base/config/export/assets.xml';
      writeRda(path.join(source, 'config.rda'), { [relative]: 'complete' }, 3);
      fs.writeFileSync(path.join(tools, 'annomod'), `#!/bin/sh
if [ "$1" = "--capabilities" ]; then printf '%s' '{"tool":"annomod","gameDataVersion":2,"games":{"1800":{},"117":{}}}'; exit 0; fi
printf 'partial output'
exit 1
`, { mode: 0o755 });
      assert.throws(() => readGameFileSync(tools, 8, source, relative, storage));
      const files = (directory: string): string[] => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(directory, entry.name); return entry.isDirectory() ? files(file) : [file];
      });
      assert.deepStrictEqual(files(storage), []);
      const recovered = readGameFileSync(external, 8, source, relative, storage);
      assert.strictEqual(fs.readFileSync(recovered, 'utf8'), 'complete');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  test('partial extractions provide symbols and retry metadata without caching the failure', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-partial-database-'));
    try {
      const base = path.join(root, 'data/base/config/export'); fs.mkdirSync(base, { recursive: true });
      fs.writeFileSync(path.join(base, 'assets.xml'), '<Assets><Asset><Values><Standard><GUID>1</GUID></Standard></Values></Asset></Assets>');
      const job = { type: 'database' as const, version: 8, gamePath: root, storage: path.join(root, 'storage'), external: root, revision: '1', extracted: true };
      const partial = await runGameDataJob<{ assets: IAsset[]; metadata?: AssetMetadata; metadataError?: string }>(job);
      assert.strictEqual(partial.assets[0].guid, '1'); assert.strictEqual(partial.metadata, undefined);
      assert.match(partial.metadataError!, /ENOENT/);
      assert.ok(!fs.existsSync(path.join(job.storage, 'native-game-data')), 'metadata failures are not persisted');
      for (const [name, xml] of [['templates.xml', '<Templates/>'], ['properties-meta.xml', '<Properties/>'], ['properties.xml', '<Properties/>']]) { fs.writeFileSync(path.join(base, name), xml); }
      fs.mkdirSync(path.join(root, 'data/base/config/game'), { recursive: true });
      fs.writeFileSync(path.join(root, 'data/base/config/game/datasets.xml'), '<DataSets/>');
      const recovered = await runGameDataJob<{ assets: IAsset[]; metadata?: AssetMetadata }>(job);
      assert.ok(recovered.metadata); assert.strictEqual(recovered.assets.length, 1);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  test('outdated archive tools are rejected with an update message', async function () {
    if (process.platform === 'win32') { this.skip(); }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-full-profile-'));
    try {
      fs.writeFileSync(path.join(root, 'annomod'), `#!/bin/sh
printf '%s' '{"gameDataVersion":1}'
`, { mode: 0o755 });
      assert.strictEqual(nativeGameDataAvailable(root, 8), false);
      await assert.rejects(runGameDataJob({ type: 'file', version: 8, gamePath: root, storage: root, external: root,
        relative: 'data/base/config/export/assets.xml', extracted: false }), /requires an update/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  test('missing tools cannot read archives but extracted files remain usable', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-legacy-'));
    try {
      assert.strictEqual(nativeGameDataAvailable(root, 8), false);
      await assert.rejects(runGameDataJob({ type: 'database', version: 8, gamePath: root, storage: root, external: root, revision: '1', extracted: false }), /requires an update/);
      const relative = 'data/base/config/export/assets.xml';
      fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.writeFileSync(path.join(root, relative), '<Assets/>');
      assert.strictEqual(await runGameDataJob({ type: 'file', version: 8, gamePath: root, storage: root, external: root, relative, extracted: true }), path.join(root, relative));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
