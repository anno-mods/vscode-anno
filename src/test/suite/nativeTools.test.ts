import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as xml2js from 'xml2js';
import { runToolSync, toolAvailable, resolveTool } from '../../tools/runtime';
import { readRdaDirectory } from '../../data/rdaIndex';
import * as rdaConsole from '../../tools/rdaConsole';

const external = path.resolve(__dirname, '../../../external');
const fixtures = path.resolve(__dirname, '../../../src/test/suite/data');

suite('native tool integration', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno native ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });

  for (const tool of ['xmltest1800', 'xmltest117'] as const) {
    (toolAvailable(external, tool) ? test : test.skip)(`${tool} applies a real patch from paths with spaces`, () => {
      const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml'), output = path.join(root, 'output.xml');
      fs.writeFileSync(target, '<Test><Value>original</Value></Test>');
      fs.writeFileSync(patch, '<ModOps><ModOp Type="replace" Path="/Test/Value"><Value>patched</Value></ModOp></ModOps>');
      runToolSync(external, tool, ['-m', root, '-o', output, target, patch], { timeout: 30000 });
      assert.ok(fs.readFileSync(output, 'utf8').includes('<Value>patched</Value>'));
      assert.ok(fs.readFileSync(target, 'utf8').includes('original'));
    });
  }

  for (const tool of ['xmltest1800', 'xmltest117'] as const) {
    for (const reference of ['fragments/outer.xml', 'fragments\\outer.xml', '/fragments/outer.xml']) {
      (toolAvailable(external, tool) ? test : test.skip)(`${tool} follows nested includes using ${reference}`, () => {
        const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml'), output = path.join(root, 'output.xml');
        fs.mkdirSync(path.join(root, 'fragments'));
        fs.writeFileSync(target, '<Test/>');
        fs.writeFileSync(patch, `<ModOps><Include File="${reference}" /></ModOps>`);
        fs.writeFileSync(path.join(root, 'fragments/outer.xml'), '<ModOps><Include File="inner.xml" /></ModOps>');
        fs.writeFileSync(path.join(root, 'fragments/inner.xml'), '<ModOps><ModOp Type="add" Path="/Test"><Nested/></ModOp></ModOps>');
        runToolSync(external, tool, ['-m', root, '-o', output, target, patch], { timeout: 30000 });
        assert.ok(fs.readFileSync(output, 'utf8').includes('<Nested'));
      });
    }
  }

  (toolAvailable(external, 'xmltest117') ? test : test.skip)('native groups repeat and respect conditions', () => {
    const target = path.join(root, 'target.xml'), patch = path.join(root, 'patch.xml'), output = path.join(root, 'output.xml');
    fs.writeFileSync(target, '<Test/>');
    fs.writeFileSync(patch, '<ModOps><Group MaxRepeat="2"><ModOp Type="add" Path="/Test"><Repeated/></ModOp></Group>'
      + '<Group Condition="false()"><ModOp Type="add" Path="/Test"><Blocked/></ModOp></Group></ModOps>');
    runToolSync(external, 'xmltest117', ['-m', root, '-o', output, target, patch], { timeout: 30000 });
    const result = fs.readFileSync(output, 'utf8');
    assert.strictEqual((result.match(/<Repeated/g) ?? []).length, 2);
    assert.ok(!result.includes('Blocked'));
  });

  (toolAvailable(external, 'fc') ? test : test.skip)('FC converter round-trips decoded feedback without changing the source', async () => {
    const source = path.join(fixtures, 'simple.cf7');
    const original = fs.readFileSync(source, 'utf8');
    const binary = path.join(root, 'simple.fc'), decoded = path.join(root, 'roundtrip.cf7');
    runToolSync(external, 'fc', ['-w', source, '-o', binary, '-y'], { timeout: 30000 });
    assert.ok(fs.existsSync(binary));
    runToolSync(external, 'fc', ['-r', binary, '-o', decoded, '-y'], { timeout: 30000 });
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

  for (const version of [1, 2]) {
    (toolAvailable(external, 'rda') ? test : test.skip)(`RDA converter and index read real version ${version} archives`, () => {
      const input = path.join(root, 'input'), output = path.join(root, 'output'), archive = path.join(root, 'test.rda');
      fs.mkdirSync(path.join(input, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(input, 'nested/example.txt'), 'RDA round trip');
      fs.writeFileSync(path.join(input, 'nested/exampleXtxt'), 'Should not match a literal path');
      runToolSync(external, 'rda', ['pack', '-v', String(version), '-f', 'nested', '-r', '-y', '-o', archive, '-n'], { cwd: input, timeout: 30000 });
      assert.ok(fs.existsSync(archive));
      assert.deepStrictEqual(readRdaDirectory(archive).sort(), ['nested/example.txt', 'nested/exampleXtxt']);
      assert.ok(rdaConsole.extract(archive, output, 'nested/example.txt', () => external));
      const files: string[] = [];
      const walk = (folder: string) => { for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const file = path.join(folder, entry.name);
        if (entry.isDirectory()) { walk(file); } else { files.push(file); }
      } };
      walk(output);
      assert.strictEqual(files.length, 1);
      assert.strictEqual(fs.readFileSync(files[0], 'utf8'), 'RDA round trip');
    });
  }
});
