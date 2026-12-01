import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { appendEnglishName, boundedEnglishName } from '../../data/assetNames';
import { parseAssetSymbols } from '../../data/symbolIndex';
import { runGameDataJob } from '../../data/gameDataWorkerClient';
import { nativeGameDataAvailable } from '../../tools/nativeGameData';
import { writeGameData, writeRda, toolsWithFailingIndex } from '../rdaFixture';
import type { IAsset } from '../../anno/xml';

const external = path.resolve(__dirname, '../../../external');
const label = 'A'.repeat(78) + ' 😀 extra words';
const expected = 'A'.repeat(78) + '…';
const assetsXml = '<Assets>' + [
  ['1', 'Product', '\n  Inline &amp; English\tname  '],
  ['2', 'Product', label],
  ['3', 'Text', 'dialogue '.repeat(10000)],
  ['4', 'Audio', 'audio '.repeat(10000)],
  ['5', 'NoLocaText', 'unlocalized '.repeat(10000)],
  ['6', 'AudioText', 'spoken '.repeat(10000)],
  ['7', '', 'inherited dialogue '.repeat(10000)],
  ['8', 'Product', ''],
  ['9', 'Product', 'Emoji 😀 name']
].map(([guid, template, text]) => `<Asset>${template ? `<Template>${template}</Template>` : '<BaseAssetGUID>3</BaseAssetGUID>'}<Values><Standard><GUID>${guid}</GUID><Name>Internal${guid}</Name></Standard><Text><LocaText><English><Text>${text}</Text></English></LocaText></Text></Values></Asset>`).join('') + '</Assets>';
const textsXml = '<TextExport><Texts>' + [
  ['1', '\n  Localized &amp; English\tname  '], ['2', label],
  ['3', 'dialogue '.repeat(10000)], ['4', 'audio '.repeat(10000)], ['7', 'inherited dialogue '.repeat(10000)]
].map(([guid, text]) => `<Text><GUID>${guid}</GUID><Text>${text}</Text></Text>`).join('') + '</Texts></TextExport>';

suite('bounded English asset names', () => {
  test('normalizes whitespace and caps names at 80 Unicode characters with an ellipsis', () => {
    assert.strictEqual(boundedEnglishName(' \n A\t & B\r\n '), 'A & B');
    assert.strictEqual(boundedEnglishName(' \n '), undefined);
    assert.strictEqual(boundedEnglishName('😀'.repeat(80)), '😀'.repeat(80));
    assert.strictEqual(boundedEnglishName('😀'.repeat(81)), '😀'.repeat(79) + '…');
    assert.strictEqual(boundedEnglishName(appendEnglishName(appendEnglishName('', 'A'.repeat(80) + ' '), 'more')), 'A'.repeat(79) + '…');
    assert.strictEqual(boundedEnglishName(appendEnglishName(appendEnglishName('', 'hello\n'), '\tworld')), 'hello world');
  });

  test('captures inline entity/CDATA labels without retaining text or audio content', () => {
    const assets = parseAssetSymbols(assetsXml);
    assert.strictEqual(assets[0].english, 'Inline & English name');
    assert.strictEqual(assets[1].english, expected);
    for (const asset of assets.slice(2, 6)) { assert.ok(!('english' in asset)); }
    const cdata = parseAssetSymbols(assetsXml.replace('Inline &amp; English', '<![CDATA[Inline & English]]>'));
    assert.strictEqual(cdata[0].english, 'Inline & English name');
  });

  test('decodes an in-memory asset label split across UTF-8 byte chunks', () => {
    const start = '<Assets><!--', beforeLabel = '--><Asset><Template>Product</Template><Values><Standard><GUID>1</GUID></Standard><Text><LocaText><English><Text>';
    const padding = ' '.repeat(256 * 1024 - 1 - Buffer.byteLength(start + beforeLabel));
    const bytes = Buffer.from(start + padding + beforeLabel + '日本語 😀</Text></English></LocaText></Text></Values></Asset></Assets>');
    assert.strictEqual(parseAssetSymbols(bytes)[0].english, '日本語 😀');
  });

  for (const version of [7, 8]) {
    for (const backend of ['native', 'javascript'] as const) {
      (nativeGameDataAvailable(external, version) && (backend === 'native' || process.platform !== 'win32') ? test : test.skip)(`${version} ${backend}: bounds labels, keeps lightweight GUIDs, and upgrades warm caches`, async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-asset-names-'));
        try {
          writeGameData(root, version, assetsXml);
          const textFile = path.join(root, version === 8 ? 'data/base/config/gui/texts_english.xml' : 'data/config/gui/texts_english.xml');
          fs.mkdirSync(path.dirname(textFile), { recursive: true });
          fs.writeFileSync(textFile, textsXml);
          const job = { type: 'database' as const, version, gamePath: root, storage: path.join(root, 'cache'),
            external: backend === 'native' ? external : toolsWithFailingIndex(root, external), revision: '1', extracted: true };
          type Result = { assets: IAsset[]; cacheHit: boolean };
          const check = (assets: IAsset[], translated: boolean) => {
            assert.strictEqual(assets.length, 9, 'keep text/audio GUIDs searchable');
            assert.strictEqual(assets[0].english, translated ? 'Localized & English name' : 'Inline & English name');
            assert.strictEqual(assets[1].english, expected);
            for (const asset of assets.slice(2, 7)) { assert.ok(!('english' in asset), asset.guid); }
            assert.ok(!('english' in assets[7]));
            assert.strictEqual(assets[8].english, translated ? undefined : 'Emoji 😀 name', 'use the localization export when present, inline English otherwise');
          };
          check((await runGameDataJob<Result>(job)).assets, true);
          const cacheDirectory = path.join(job.storage, 'native-game-data');
          const cacheFile = path.join(cacheDirectory, fs.readdirSync(cacheDirectory)[0]);
          const snapshot = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
          assert.strictEqual(snapshot.formatVersion, 4);
          assert.ok(!('texts' in snapshot), 'never persist full localization');
          assert.ok(fs.statSync(cacheFile).size < 10000, 'dialogue must not bloat the index');
          assert.strictEqual((await runGameDataJob<Result>(job)).cacheHit, true);
          snapshot.formatVersion = 3;
          for (const asset of snapshot.assets) { delete asset.english; }
          fs.writeFileSync(cacheFile, JSON.stringify(snapshot));
          const upgraded = await runGameDataJob<Result>(job);
          assert.strictEqual(upgraded.cacheHit, false);
          check(upgraded.assets, true);
          fs.writeFileSync(textFile, textsXml.replace('Localized &amp; English', 'Updated English'));
          assert.strictEqual((await runGameDataJob<Result>({ ...job, revision: '2' })).assets[0].english, 'Updated English name');
          fs.unlinkSync(textFile);
          check((await runGameDataJob<Result>({ ...job, revision: '3' })).assets, false);
          if (backend === 'native') {
            const archive = path.join(root, 'game.rda');
            const files: Record<string, string> = {};
            const add = (directory: string) => { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
              const file = path.join(directory, entry.name);
              if (entry.isDirectory()) { add(file); } else { files[path.relative(root, file).split(path.sep).join('/')] = fs.readFileSync(file, 'utf8'); }
            } };
            add(path.join(root, 'data'));
            files[path.relative(root, textFile).split(path.sep).join('/')] = textsXml;
            writeRda(archive, files, 7);
            check((await runGameDataJob<Result>({ ...job, gamePath: archive, revision: 'archive', extracted: false })).assets, true);
          }
        } finally { fs.rmSync(root, { recursive: true, force: true }); }
      });
    }
  }
});
