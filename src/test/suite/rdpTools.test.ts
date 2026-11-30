/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as xml2js from 'xml2js';
import { runToolSync, toolAvailable } from '../../tools/runtime';

const extension = path.resolve(__dirname, '../../..');
const external = process.env.ANNO_RDP_TOOLS || path.join(extension, 'external');
const fixtures = path.join(extension, 'src/test/suite/data');
const nativeTest = toolAvailable(external, 'annomod') ? test : test.skip;

suite('native RDP conversions', () => {
  let root: string;
  let rdp: typeof import('../../tools/rdp');
  suiteSetup(() => {
    if (process.env.CI) { assert.ok(toolAvailable(external, 'annomod'), 'CI requires native RDP support'); }
    if (toolAvailable(external, 'annomod')) {
      assert.strictEqual(JSON.parse(runToolSync(external, 'annomod', ['--capabilities'], { encoding: 'utf8' })).rdpVersion, 1);
    }
    const filename = require.resolve('../../tools/rdp'), localRequire = createRequire(filename);
    rdp = {} as typeof rdp;
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports: rdp, require(name: string) {
      return name === '../utils/logger' ? { log() {}, error() {} } : localRequire(name);
    } }, { filename });
    rdp.init(external);
  });
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno RDP spaces 日本語 ')); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  nativeTest('reads legacy FileDBReader binary arrays and preserves metadata', async () => {
    const result = await rdp.Rdp.fromRdp(path.join(fixtures, 'rdp/legacy.rdp'));
    assert.strictEqual(result?.content().FrameTime, '33.333336');
    assert.strictEqual(result?.content().T_Positions, 'CDATA[-32768 -32767 -1 0 1 32767]');
    assert.strictEqual(result?.content().T_Rotations, 'CDATA[0 60 93 255 128 1]');
  });

  nativeTest('raw XML round-trips through the extension wrapper with dotted filenames', async () => {
    const binary = path.join(root, 'sparks.effect.rdp');
    assert.ok(await rdp.xmlToRdp(path.join(fixtures, 'rdp/legacy.rdp.xml'), root));
    fs.renameSync(path.join(root, 'legacy.rdp'), binary);
    await rdp.rdpToXml(binary, root);
    const expected = await xml2js.parseStringPromise(fs.readFileSync(path.join(fixtures, 'rdp/legacy.rdp.xml'), 'utf8'));
    const actual = await xml2js.parseStringPromise(fs.readFileSync(binary + '.xml', 'utf8'));
    assert.deepStrictEqual(actual, expected);
  });

  nativeTest('simplified particle XML round-trips with positions, colors and frame timing', async () => {
    const source = path.join(fixtures, 'sparks.rdp.xml');
    assert.ok(await rdp.xmlToRdp(source, root));
    await rdp.rdpToXml(path.join(root, 'sparks.rdp'), root, { simplify: true, dontOverwrite: true });
    assert.deepStrictEqual(await xml2js.parseStringPromise(fs.readFileSync(path.join(root, 'sparks.rdp.xml'), 'utf8')),
      await xml2js.parseStringPromise(fs.readFileSync(source, 'utf8')));
  });

  nativeTest('rebuilding an RDP replaces the previous output', async () => {
    const target = path.join(root, 'legacy.rdp');
    fs.writeFileSync(target, 'previous build');
    assert.ok(await rdp.xmlToRdp(path.join(fixtures, 'rdp/legacy.rdp.xml'), root));
    assert.strictEqual((await rdp.Rdp.fromRdp(target))?.content().FrameTime, '33.333336');
  });

  nativeTest('encoding failure preserves existing output and nearby XML files', async () => {
    const target = path.join(root, 'legacy.rdp');
    fs.writeFileSync(target, 'keep binary');
    fs.writeFileSync(path.join(root, 'legacy-temp.xml'), 'keep nearby XML');
    const source = path.join(root, 'source/legacy.rdp.xml');
    fs.mkdirSync(path.dirname(source));
    fs.writeFileSync(source, '<Content><P_Materials>CDATA[256]</P_Materials></Content>');
    assert.strictEqual(await rdp.xmlToRdp(source, root), false);
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'keep binary');
    assert.strictEqual(fs.readFileSync(path.join(root, 'legacy-temp.xml'), 'utf8'), 'keep nearby XML');
  });
});
