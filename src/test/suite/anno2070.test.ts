import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GameVersion, ModInfo, getAssetsXmlPath, gameVersionName } from '../../anno';
import { gameDataPaths } from '../../anno/gameDataPaths';
import { read2070Assets, parse2070Texts } from '../../data/anno2070';
import { runGameDataJob } from '../../data/gameDataWorkerClient';
import { nativeGameDataAvailable } from '../../tools/nativeGameData';
import * as annomod from '../../tools/annomod';
import { writeRda } from '../rdaFixture';
import type { AssetMetadata } from '../../data/assetMetadata';
import type { IAsset } from '../../anno/xml';

const external = path.resolve(__dirname, '../../../external');
suite('Anno 2070', () => {
  test('reads UTF-16 localization without treating comments or embedded equals as keys', () => {
    const texts = parse2070Texts(Buffer.from('\ufeff# header\r\n123=City=Center\r\n456=Harbor\r\n', 'utf16le'));
    assert.deepStrictEqual(texts, { '123': 'City=Center', '456': 'Harbor' });
  });

  test('loads linked asset groups once, including cyclic references', async () => {
    const files: Record<string, string> = {
      'data/config/game/assets.xml': '<AssetList><Group><FileName>data/config/dlc/assets.xml</FileName></Group></AssetList>',
      'data/config/dlc/assets.xml': '<Group><FileName>data/config/game/assets.xml</FileName><Assets><Asset><Template>Building</Template><Values><Standard><GUID>123</GUID></Standard></Values></Asset></Assets></Group>'
    };
    const reads: string[] = [];
    const assets = await read2070Assets(async relative => { reads.push(relative); return Buffer.from(files[relative]); });
    assert.deepStrictEqual(reads, Object.keys(files));
    assert.deepStrictEqual(assets.map(asset => asset.guid), ['123']);
  });

  (nativeGameDataAvailable(external, 5) ? test : test.skip)('loads 2070 exports and diffs through the 1800 engine', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-2070-'));
    try {
      const source = path.join(root, 'game'), mod = path.join(root, 'mod'), paths = gameDataPaths(5);
      const content = '<Assets><Asset><Template>Building</Template><Values><Standard><GUID>123</GUID><Name>Before</Name></Standard></Values></Asset></Assets>';
      writeRda(path.join(source, 'patch8.rda'), {
        [paths.assets]: content,
        [paths.templates]: '<Templates><Template><Name>Building</Name><Properties><Standard/></Properties></Template></Templates>',
        [paths.properties]: '<Properties><Property><Name>Standard</Name><ValueDefinition><Name>Name</Name><DataType>String</DataType></ValueDefinition></Property></Properties>',
        [paths.datasets]: '<DataSets/>',
        'data/loca/eng/txt/interface.txt': '123=City Center\r\n'
      });
      fs.mkdirSync(mod);
      fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({ Anno: 5, ModID: 'test-2070' }));
      assert.strictEqual(ModInfo.read(mod)!.game, GameVersion.Anno5);
      assert.strictEqual(gameVersionName(GameVersion.Anno5), 'Anno 2070');
      const patch = getAssetsXmlPath(mod, GameVersion.Anno5)!;
      fs.mkdirSync(path.dirname(patch), { recursive: true });
      const body = '<ModOps><ModOp Type="replace" GUID="123" Path="/Values/Standard/Name"><Name>After</Name></ModOp></ModOps>';
      fs.writeFileSync(patch, body);
      const database = await runGameDataJob<{ assets: IAsset[]; metadata: AssetMetadata }>({
        type: 'database', version: 5, gamePath: source, external, storage: path.join(root, 'cache'), revision: '1', extracted: false
      });
      assert.strictEqual(database.assets[0].english, 'City Center');
      assert.ok(database.metadata.templates.has('Building'));
      assert.strictEqual(database.metadata.properties.get('Standard')!.fields[0].name, 'Name');
      annomod.init(relative => path.resolve(external, '..', relative));
      const diff = annomod.diff({ source, path: paths.assets }, body, patch, mod, undefined);
      assert.ok(diff.original.includes('<Name>Before</Name>'));
      assert.ok(diff.patched.includes('<Name>After</Name>'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
