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

  (nativeGameDataAvailable(external, 5) ? test : test.skip)('loads 2070 exports and diffs short ModOps through the 2070 engine', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-2070-'));
    try {
      const source = path.join(root, 'game'), mod = path.join(root, 'mod'), paths = gameDataPaths(5);
      const content = '<Assets><Asset><Template>Building</Template><Values><Standard><GUID>10035</GUID><Name>Warehouse</Name></Standard><Warehouse><Capacity>40</Capacity></Warehouse></Values></Asset></Assets>';
      writeRda(path.join(source, 'patch8.rda'), {
        [paths.assets]: content,
        [paths.templates]: '<Templates><Template><Name>Building</Name><Properties><Standard/><Warehouse/></Properties></Template></Templates>',
        [paths.properties]: '<Properties><Property><Name>Standard</Name><ValueDefinition><Name>Name</Name><DataType>String</DataType></ValueDefinition></Property><Property><Name>Warehouse</Name><ValueDefinition><Name>Capacity</Name><DataType>Int</DataType></ValueDefinition></Property></Properties>',
        [paths.datasets]: '<DataSets/>',
        'data/loca/eng/txt/interface.txt': '10035=Warehouse\r\n'
      });
      fs.mkdirSync(mod);
      fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({ Anno: 5, ModID: 'test-2070', Version: '1.0.0' }));
      assert.strictEqual(ModInfo.read(mod)!.game, GameVersion.Anno5);
      assert.strictEqual(gameVersionName(GameVersion.Anno5), 'Anno 2070');
      const patch = getAssetsXmlPath(mod, GameVersion.Anno5)!;
      fs.mkdirSync(path.dirname(patch), { recursive: true });
      const body = '<ModOps>\n<ModOp Replace="@10035/Warehouse/Capacity"><Capacity>80</Capacity></ModOp>\n</ModOps>';
      fs.writeFileSync(patch, body);
      const database = await runGameDataJob<{ assets: IAsset[]; metadata: AssetMetadata }>({
        type: 'database', version: 5, gamePath: source, external, storage: path.join(root, 'cache'), revision: '1', extracted: false
      });
      assert.strictEqual(database.assets[0].english, 'Warehouse');
      assert.ok(database.metadata.templates.has('Building'));
      assert.strictEqual(database.metadata.properties.get('Standard')!.fields[0].name, 'Name');
      annomod.init(relative => path.resolve(external, '..', relative));
      const diff = annomod.diff({ source, path: paths.assets }, body, patch, mod, undefined);
      assert.ok(diff.original.includes('<Capacity>40</Capacity>'));
      assert.ok(diff.patched.includes('<Capacity>80</Capacity>'));
      const target = { source, path: paths.assets };
      for (const issues of [annomod.fetchIssues(target, mod, patch, paths.assets, body, undefined),
        await annomod.fetchIssuesAsync(target, mod, patch, paths.assets, body, undefined)]) {
        assert.strictEqual(issues.filter(issue => issue.time === undefined).length, 0);
        assert.ok(issues.some(issue => issue.modOpType === 'ModOp' && issue.line === 1 && issue.time !== undefined));
        assert.ok(issues.some(issue => issue.modOpType === 'Group' && issue.line === 0 && issue.time !== undefined));
      }
      const invalid = body.replace('Replace="@10035/Warehouse/Capacity"', 'Type="invalid" Path="/"');
      const errors = await annomod.fetchIssuesAsync(target, mod, patch, paths.assets, invalid, undefined);
      assert.ok(errors.some(issue => issue.error && issue.line === 1 && issue.message.includes('Unknown ModOp invalid')));
      assert.ok(errors.every(issue => !issue.message.includes('Command failed')));
      const template = fs.readFileSync(path.resolve(external, '../templates/anno2070', paths.assets), 'utf8');
      assert.ok(template.includes('<Group>'));
      assert.ok(template.includes('https://jakobharder.github.io/anno-mod-loader/'));
      assert.ok(template.includes('largely follows Anno 117 ModOp rules'));
      for (const empty of ['<ModOps/>', template]) {
        const issues = await annomod.fetchIssuesAsync(target, mod, patch, paths.assets, empty, undefined);
        assert.strictEqual(issues.filter(issue => issue.time === undefined).length, 0);
        assert.ok(issues.some(issue => issue.time !== undefined));
      }
      assert.ok(annomod.show('10035', target, GameVersion.Anno5).includes('<Capacity>40</Capacity>'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
