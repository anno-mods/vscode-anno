import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runGameDataJob } from '../../data/gameDataWorkerClient';
import { parseAssetMetadata, serializeMetadata } from '../../data/assetMetadataModel';
import type { AssetMetadata } from '../../data/assetMetadataModel';
import { prepareVanillaAssets } from '../../data/vanillaTemplateBaseline';
import { parseAssetSymbols } from '../../data/symbolIndex';
import { nativeGameDataAvailable } from '../../tools/nativeGameData';
import { runToolSync, toolAvailable } from '../../tools/runtime';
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
        assert.strictEqual(database.assets[0].properties, database.assets[1].properties);
        assert.deepStrictEqual(serializeMetadata(database.metadata), JSON.parse(JSON.stringify(serializeMetadata(parseAssetMetadata(sources)))));
        fs.writeFileSync(path.join(root, files.assets), sources.assets.replace('A &amp; B', 'Changed'));
        assert.strictEqual((await runGameDataJob<Database>(job)).assets[0].name, 'A & B', 'unchanged revision reuses the snapshot');
        assert.strictEqual((await runGameDataJob<Database>({ ...job, revision: '2' })).assets[0].name, 'Changed');
        for (const file of fs.readdirSync(path.join(job.storage, 'native-game-data'))) { fs.writeFileSync(path.join(job.storage, 'native-game-data', file), '{broken'); }
        assert.strictEqual((await runGameDataJob<Database>({ ...job, revision: '2' })).assets[0].name, 'Changed', 'corrupt cache rebuilds');
        const read = runToolSync(external, version === 8 ? 'xmltest117' : 'xmltest1800', ['-c', 'read', '--source', root, files.assets], { encoding: 'utf8' });
        assert.ok(read.includes('Changed'));
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
  }
  for (const version of [7, 8]) {
    (nativeGameDataAvailable(external, version) && toolAvailable(external, 'rda') ? test : test.skip)(`${version}: reads archive bytes through the worker and invalidates extracted files`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-native-file-'));
      try {
        const relative = version === 8 ? 'data/base/config/export/assets.xml' : 'data/config/export/main/asset/assets.xml';
        const input = path.join(root, 'input'), gamePath = path.join(root, 'game');
        const source = path.join(input, relative);
        fs.mkdirSync(path.dirname(source), { recursive: true }); fs.mkdirSync(gamePath);
        const archive = path.join(gamePath, version === 8 ? 'config.rda' : 'data10.rda');
        const pack = (text: string) => {
          fs.writeFileSync(source, text);
          runToolSync(external, 'rda', ['pack', '-v', '2', '-f', 'data', '-r', '-y', '-o', archive, '-n'], { cwd: input, stdio: 'pipe', timeout: 30000 });
        };
        const job = { type: 'file' as const, version, gamePath, relative, external, storage: path.join(root, 'storage'), extracted: false };
        pack('<Assets>original</Assets>');
        const first = await runGameDataJob<string>(job);
        assert.strictEqual(fs.readFileSync(first, 'utf8'), '<Assets>original</Assets>');
        assert.strictEqual(await runGameDataJob(job), first);
        pack('<Assets>replacement</Assets>');
        const second = await runGameDataJob<string>(job);
        assert.notStrictEqual(second, first);
        assert.strictEqual(fs.readFileSync(second, 'utf8'), '<Assets>replacement</Assets>');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    });
  }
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
  test('version 1 capabilities remain supported without profile negotiation', function () {
    if (process.platform === 'win32') { this.skip(); }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-full-profile-'));
    try {
      fs.writeFileSync(path.join(root, 'xmltest117'), `#!/bin/sh
printf '%s' '{"gameDataVersion":1}'
`, { mode: 0o755 });
      assert.strictEqual(nativeGameDataAvailable(root, 8), true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  test('a missing or old binary leaves the JavaScript fallback available', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-legacy-'));
    try {
      assert.strictEqual(nativeGameDataAvailable(root, 8), false);
      await assert.rejects(runGameDataJob({ type: 'database', version: 8, gamePath: root, storage: root, external: root, revision: '1', extracted: true }), /ENOENT/);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
