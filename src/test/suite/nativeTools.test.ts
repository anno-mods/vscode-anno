import * as annomod from '../../tools/annomod';
/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as xml2js from 'xml2js';
import { runToolSync, toolAvailable } from '../../tools/runtime';
import { writeRda } from '../rdaFixture';
import { nativeGameDataAvailable, gameDataTool, readGameFileSync } from '../../tools/nativeGameData';
import { ModRegistry } from '../../data/modRegistry';

const external = path.resolve(__dirname, '../../../external');
const fixtures = path.resolve(__dirname, '../../../src/test/suite/data');

suite('native tool integration', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno native ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  (toolAvailable(external, 'annomod') ? test : test.skip)('117 direct Asset ModOps work in live validation, diff and mod tests (#63, #66)', async () => {
    const target = path.join(root, 'direct-input.xml'), patch = path.join(root, 'assets.xml');
    fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify({ ModID: 'direct-asset', Anno: 8 }));
    fs.writeFileSync(target, '<AssetList><Groups><Group><Assets><Asset><Values><Standard><GUID>100780</GUID><Name>base</Name></Standard></Values></Asset></Assets></Group></Groups></AssetList>');
    const content = '<ModOps><Asset><BaseAssetGUID>100780</BaseAssetGUID><Values><Standard><GUID>1600000001</GUID><Name>probe</Name></Standard></Values></Asset>'
      + '<ModOp Type="add" GUID="1600000001" Path="/Values"><Probe/></ModOp></ModOps>';
    fs.writeFileSync(patch, content);
    annomod.init(relative => path.resolve(external, '..', relative));
    const issues = await annomod.fetchIssuesAsync(target, root, patch, 'assets.xml', content, undefined);
    assert.deepStrictEqual(issues.filter(issue => issue.time === undefined), []);
    const diff = annomod.diff(target, content, patch, root, undefined);
    assert.ok(diff.patched.includes('<GUID>1600000001</GUID>'), diff.patched);
    assert.ok(diff.patched.includes('<Probe'), diff.patched);
    assert.ok(!diff.patched.includes('<Name>base</Name>'), 'asset diffs must stay compact');
    assert.ok(!diff.original.includes('1600000001'), diff.original);
    const output = path.join(root, 'output');
    fs.mkdirSync(output);
    fs.writeFileSync(path.join(root, 'direct-expectation.xml'), [
      '<AssetList>', '<Groups>', '<Group>', '<Assets>', '<Asset>', '<Values>', '<Standard>',
      '<GUID>100780</GUID>', '<Name>base</Name>', '</Standard>', '</Values>', '</Asset>',
      '<Asset>', '<BaseAssetGUID>100780</BaseAssetGUID>', '<Values>', '<Standard>',
      '<GUID>1600000001</GUID>', '<Name>probe</Name>', '</Standard>', '<Probe />', '</Values>',
      '</Asset>', '</Assets>', '</Group>', '</Groups>', '</AssetList>'
    ].join('\n'));
    assert.strictEqual(annomod.test(root, root, patch, output), true);
    assert.ok(fs.readFileSync(path.join(output, 'patched.xml'), 'utf8').includes('<Probe'));
  });

  for (const version of [7, 8]) {
    (toolAvailable(external, 'annomod') ? test : test.skip)(`game ${version} diffs generic XML with prerequisites and selected patch content (#60)`, async () => {
      const mod = path.join(root, 'main'), dependency = path.join(root, 'dependency');
      const relative = 'data/config/engine/camera.xml';
      const id = `camera-${path.basename(root)}`;
      for (const folder of [mod, dependency]) { fs.mkdirSync(path.dirname(path.join(folder, relative)), { recursive: true }); }
      fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({ ModID: 'camera-diff', Anno: version,
        ...(version === 7 ? { ModDependencies: [id], LoadAfterIds: [id] } : { Dependencies: { Require: [id], LoadAfter: [id] } }) }));
      fs.writeFileSync(path.join(dependency, 'modinfo.json'), JSON.stringify({ ModID: id, Anno: version }));
      fs.writeFileSync(path.join(dependency, relative), '<ModOps><ModOp Type="add" Path="/Camera"><Shared>dependency</Shared></ModOp></ModOps>');
      const target = path.join(root, 'camera.xml'), patch = path.join(mod, relative);
      // The root scanner must tolerate declarations, comments and chunk boundaries.
      const original = '<?xml version="1.0" encoding="UTF-8"?><!--' + 'camera '.repeat(1000)
        + '--><Camera><Unchanged>keep</Unchanged><Value>original</Value></Camera>';
      fs.writeFileSync(target, original);
      const content = '<ModOps><ModOp Type="replace" Path="/Camera/Shared"><Shared>selected</Shared></ModOp></ModOps>';
      const diskContent = '<ModOps><ModOp Type="remove" Path="/Camera/Unchanged"/></ModOps>';
      fs.writeFileSync(patch, diskContent);
      annomod.init(relative => path.resolve(external, '..', relative));
      await ModRegistry.useAsync(root, true);
      const result = annomod.diff(target, content, patch, mod, undefined);
      const before = await xml2js.parseStringPromise(result.original), after = await xml2js.parseStringPromise(result.patched);
      assert.deepStrictEqual(before, { Camera: { Unchanged: ['keep'], Value: ['original'], Shared: ['dependency'] } });
      assert.deepStrictEqual(after, { Camera: { Unchanged: ['keep'], Value: ['original'], Shared: ['selected'] } });
      assert.strictEqual(fs.readFileSync(target, 'utf8'), original);
      assert.strictEqual(fs.readFileSync(patch, 'utf8'), diskContent);
    });
  }

  for (const game of ['1800', '117']) {
    const tool = 'annomod';
    (toolAvailable(external, tool) ? test : test.skip)(`annomod ${game} supports legacy merge wrappers with scalar content substitution`, () => {
      const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml'), output = path.join(root, 'output.xml');
      fs.writeFileSync(target, '<AssetList><Asset><Values><Standard><GUID>3</GUID></Standard><Factory><Amount>1</Amount></Factory></Values></Asset></AssetList>');
      fs.writeFileSync(patch, '<ModOps><ModOp Type="merge" GUID="3" Path="/Values/Factory" Content="~/Values/Standard/GUID/text()"><Factory><Amount><ModOpContent/></Amount></Factory></ModOp></ModOps>');
      runToolSync(external, tool, ['patch', game, '-m', root, '-o', output, target, patch], { timeout: 30000 });
      const doc = fs.readFileSync(output, 'utf8');
      assert.ok(doc.includes('<Amount>3</Amount>'), doc);
      assert.strictEqual((doc.match(/<Factory>/g) ?? []).length, 1);
    });

    (toolAvailable(external, tool) ? test : test.skip)(`annomod ${game} applies a real patch from paths with spaces`, () => {
      const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml'), output = path.join(root, 'output.xml');
      fs.writeFileSync(target, '<Test><Value>original</Value></Test>');
      fs.writeFileSync(patch, '<ModOps><ModOp Type="replace" Path="/Test/Value"><Value>patched</Value></ModOp></ModOps>');
      runToolSync(external, tool, ['patch', game, '-m', root, '-o', output, target, patch], { timeout: 30000 });
      assert.ok(fs.readFileSync(output, 'utf8').includes('<Value>patched</Value>'));
      assert.ok(fs.readFileSync(target, 'utf8').includes('original'));
    });
  }

  for (const game of ['1800', '117']) {
    const tool = 'annomod';
    for (const reference of ['fragments/outer.xml', 'fragments\\outer.xml', '/fragments/outer.xml']) {
      (toolAvailable(external, tool) ? test : test.skip)(`annomod ${game} follows nested includes using ${reference}`, () => {
        const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml'), output = path.join(root, 'output.xml');
        fs.mkdirSync(path.join(root, 'fragments'));
        fs.writeFileSync(target, '<Test/>');
        fs.writeFileSync(patch, `<ModOps><Include File="${reference}" /></ModOps>`);
        fs.writeFileSync(path.join(root, 'fragments/outer.xml'), '<ModOps><Include File="inner.xml" /></ModOps>');
        fs.writeFileSync(path.join(root, 'fragments/inner.xml'), '<ModOps><ModOp Type="add" Path="/Test"><Nested/></ModOp></ModOps>');
        runToolSync(external, tool, ['patch', game, '-m', root, '-o', output, target, patch], { timeout: 30000 });
        assert.ok(fs.readFileSync(output, 'utf8').includes('<Nested'));
      });
    }
  }

  for (const version of [7, 8]) {
    for (const configured of [false, true]) {
      (toolAvailable(external, 'annomod') ? test : test.skip)(`game ${version} prepatches dependencies with modsFolder ${configured ? 'configured' : 'unset'}`, async () => {
        const mod = path.join(root, 'main'), dependency = path.join(root, 'shared');
        const relative = version === 7 ? 'data/config/export/main/asset/assets.xml' : 'data/base/config/export/assets.xml';
        const id = `shared-${path.basename(root)}`;
        for (const folder of [mod, dependency]) { fs.mkdirSync(path.dirname(path.join(folder, relative)), { recursive: true }); }
        fs.writeFileSync(path.join(mod, 'modinfo.json'), JSON.stringify({
          ModID: 'prepatch-test', Anno: version,
          ...(version === 7 ? { ModDependencies: [id], LoadAfterIds: [id] }
            : { Dependencies: { Require: [id], LoadAfter: [id] } })
        }));
        fs.writeFileSync(path.join(dependency, 'modinfo.json'), JSON.stringify({ ModID: id, Anno: version }));
        fs.writeFileSync(path.join(dependency, relative), '<ModOps><ModOp Type="add" GUID="123" Path="/Values"><Shared/></ModOp></ModOps>');
        const content = '<ModOps><ModOp Type="add" GUID="123" Path="/Values/Shared"><Residence/></ModOp></ModOps>';
        const patch = path.join(mod, relative), target = path.join(root, 'target.xml');
        fs.writeFileSync(patch, content);
        fs.writeFileSync(target, '<AssetList><Asset><Values><Standard><GUID>123</GUID></Standard></Values></Asset></AssetList>');
        annomod.init(relative => path.resolve(external, '..', relative));
        // Prove the main patch requires the dependency, then discover it as the editor does.
        assert.ok(annomod.fetchIssues(target, mod, patch, relative, content, undefined)
          .some(issue => issue.message.startsWith('No matching node')));
        if (!configured) { await ModRegistry.useAsync(root, true); }
        const modsFolder = configured ? root : undefined;
        assert.deepStrictEqual(annomod.fetchIssues(target, mod, patch, relative, content, modsFolder)
          .filter(issue => issue.time === undefined), []);
        const diff = annomod.diff(target, content, patch, mod, modsFolder);
        assert.ok(diff.original.includes('<Shared'));
        assert.ok(!diff.original.includes('<Residence'));
        assert.ok(diff.patched.includes('<Residence'));
      });
    }

    (toolAvailable(external, 'annomod') ? test : test.skip)(`game ${version} preserves precise diagnostics when native patching fails`, () => {
      const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml');
      fs.writeFileSync(path.join(root, 'modinfo.json'), JSON.stringify({ ModID: 'parse-test', Anno: version }));
      fs.writeFileSync(target, '<Test/>');
      const content = '<ModOps>\n<ModOp Type="add" Path="/Test"><Partial/></ModOp>';
      fs.writeFileSync(patch, content);
      annomod.init(relative => path.resolve(external, '..', relative));
      const issues = annomod.fetchIssues(target, root, patch, 'patch.xml', content, undefined);
      assert.ok(issues.some(issue => issue.error && issue.message.startsWith('Failed to parse:') && issue.file === 'patch.xml' && issue.line === 1), JSON.stringify(issues));
      assert.ok(!issues.some(issue => issue.message.includes('failed with exception')));
    });
  }

  (toolAvailable(external, 'annomod') ? test : test.skip)('native groups repeat and respect conditions', () => {
    const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml'), output = path.join(root, 'output.xml');
    fs.writeFileSync(target, '<Test/>');
    fs.writeFileSync(patch, '<ModOps><Group MaxRepeat="2"><ModOp Type="add" Path="/Test"><Repeated/></ModOp></Group>'
      + '<Group Condition="false()"><ModOp Type="add" Path="/Test"><Blocked/></ModOp></Group></ModOps>');
    runToolSync(external, 'annomod', ['patch', '117', '-m', root, '-o', output, target, patch], { timeout: 30000 });
    const result = fs.readFileSync(output, 'utf8');
    assert.strictEqual((result.match(/<Repeated/g) ?? []).length, 2);
    assert.ok(!result.includes('Blocked'));
  });

  (toolAvailable(external, 'annomod') ? test : test.skip)('FC converter round-trips decoded feedback without changing the source', async () => {
    const source = path.join(fixtures, 'simple.cf7');
    const original = fs.readFileSync(source, 'utf8');
    const binary = path.join(root, 'simple.fc'), decoded = path.join(root, 'roundtrip.cf7');
    runToolSync(external, 'annomod', ['fc', '-w', source, '-o', binary, '-y'], { timeout: 30000 });
    assert.ok(fs.existsSync(binary));
    runToolSync(external, 'annomod', ['fc', '-r', binary, '-o', decoded, '-y'], { timeout: 30000 });
    assert.deepStrictEqual(await xml2js.parseStringPromise(fs.readFileSync(decoded, 'utf8')),
      await xml2js.parseStringPromise(original));
    assert.strictEqual(fs.readFileSync(source, 'utf8'), original);
  });

  for (const locale of ['de_DE.UTF-8', 'fr_FR.UTF-8']) {
    (toolAvailable(external, 'annomod') ? test : test.skip)(`portable RDP numbers stay invariant under ${locale}`, async () => {
      const source = path.join(root, 'sample.xml'), write = path.join(root, 'write'), read = path.join(root, 'read');
      fs.mkdirSync(write); fs.mkdirSync(read);
      fs.writeFileSync(source, '<Content><FrameCount>1</FrameCount><FrameTime>1.5</FrameTime></Content>');
      const env = { ...process.env, LANG: locale, LC_ALL: locale };
      runToolSync(external, 'annomod', ['rdp', '--encode', source, '-o', path.join(write, 'sample.rdp')], { cwd: write, env, timeout: 30000 });
      runToolSync(external, 'annomod', ['rdp', '--decode', path.join(write, 'sample.rdp'), '-o', path.join(read, 'sample.xml')], { cwd: read, env, timeout: 30000 });
      const content = await xml2js.parseStringPromise(fs.readFileSync(path.join(read, 'sample.xml'), 'utf8'));
      assert.strictEqual(content.Content.FrameTime[0], '1.5');
    });
  }

  const cases = [7, 8].flatMap(version => [false, true].flatMap(legacy =>
    [0, 1, 2, 3, 4, 5, 6, 7].map(flags => ({ version, legacy, flags }))));
  for (const { version, legacy, flags } of cases) {
    (nativeGameDataAvailable(external, version) ? test : test.skip)(`annomod ${version} reads/lists RDA ${legacy ? '2.0' : '2.2'} flags ${flags}`, () => {
      const archive = path.join(root, 'test.rda');
      const payload = Buffer.from('RDA round trip\0 日本語\r\n');
      writeRda(archive, { 'nested/example.txt': payload, 'nested/exampleXtxt': 'Should not match a literal path' }, flags, legacy);
      const files = JSON.parse(runToolSync(external, gameDataTool(version), ['list', '--source', archive, '--json'], { encoding: 'utf8' }));
      assert.deepStrictEqual(files.map((file: any) => file.path), ['nested/example.txt', 'nested/exampleXtxt']);
      const target = readGameFileSync(external, version, archive, 'nested/example.txt', path.join(root, 'cache'));
      assert.deepStrictEqual(fs.readFileSync(target), payload);
      assert.strictEqual(readGameFileSync(external, version, archive, 'nested/example.txt', path.join(root, 'cache')), target);
      const output = path.join(root, 'extracted');
      runToolSync(external, gameDataTool(version), ['extract', '--source', archive, '--filter', 'nested/example.txt', '-o', output]);
      assert.deepStrictEqual(fs.readdirSync(path.join(output, 'nested')), ['example.txt']);
      assert.deepStrictEqual(fs.readFileSync(path.join(output, 'nested/example.txt')), payload);
    });
  }

});
