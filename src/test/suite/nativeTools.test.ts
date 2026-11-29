import * as annomod from '../../tools/annomod';
/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as xml2js from 'xml2js';
import { runToolSync, toolAvailable, resolveTool } from '../../tools/runtime';
import { writeRda } from '../rdaFixture';
import { nativeGameDataAvailable, gameDataTool, readGameFileSync } from '../../tools/nativeGameData';

const external = path.resolve(__dirname, '../../../external');
const fixtures = path.resolve(__dirname, '../../../src/test/suite/data');

suite('native tool integration', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno native ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  for (const game of ['1800', '117']) {
    const tool = 'annomod';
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

  const portableFileDb = toolAvailable(external, 'filedb') && resolveTool(external, 'filedb').managed;
  for (const locale of ['de_DE.UTF-8', 'fr_FR.UTF-8']) {
    (portableFileDb ? test : test.skip)(`portable RDP numbers stay invariant under ${locale}`, async () => {
      const source = path.join(root, 'sample.xml'), write = path.join(root, 'write'), read = path.join(root, 'read');
      fs.mkdirSync(write); fs.mkdirSync(read);
      fs.writeFileSync(source, '<Content><FrameCount>1</FrameCount><FrameTime>1.5</FrameTime></Content>');
      const interpreter = path.join(external, 'managed/FileDBReader/FileFormats/rdp.xml');
      const env = { ...process.env, LANG: locale, LC_ALL: locale };
      runToolSync(external, 'filedb', ['hextofc', '-f', source, '-i', interpreter], { cwd: write, env, timeout: 30000 });
      runToolSync(external, 'filedb', ['fctohex', '-f', path.join(write, 'sample.fc'), '-i', interpreter], { cwd: read, env, timeout: 30000 });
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
