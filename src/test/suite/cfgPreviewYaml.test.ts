/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseStringPromise } from 'xml2js';
import { loadCfgSource } from '../../features/cfgPreview/source';
import { buildPreview } from '../../features/cfgPreview/scene';
import { disposeAnnomodSessions } from '../../tools/annomodSession';
import { toolAvailable } from '../../tools/runtime';
import { writeRda } from '../rdaFixture';

const extension = path.resolve(__dirname, '../../..'), external = path.join(extension, 'external');
suite('CFG YAML preview sources', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno yaml preview ')); });
  teardown(() => { disposeAnnomodSessions(); fs.rmSync(root, { recursive: true, force: true }); });
  test('matches the existing converter fixture without generating files', async () => {
    const source = path.join(extension, 'src/test/suite/data/reskin');
    for (const name of ['in-config.cfg', 'in-modified.cfg.yaml']) { fs.copyFileSync(path.join(source, name), path.join(root, name)); }
    const warnings: string[] = [];
    const result = await loadCfgSource(path.join(root, 'in-modified.cfg.yaml'), undefined, { warn: message => warnings.push(message) });
    assert.deepStrictEqual(await parseStringPromise(result), await parseStringPromise(fs.readFileSync(path.join(source, 'expected.cfg'), 'utf8')));
    assert.deepStrictEqual(warnings, []);
    assert.deepStrictEqual(fs.readdirSync(root).sort(), ['in-config.cfg', 'in-modified.cfg.yaml']);
  });
  test('resolves relative variant chains and reports unmatched modifications', async () => {
    fs.writeFileSync(path.join(root, 'base.cfg'), '<Config><Name>base</Name><Remove>old</Remove></Config>');
    fs.writeFileSync(path.join(root, 'middle.cfg.yaml'), 'variant:\n  source: base.cfg\n  modifications:\n    - xpath: //Config\n      Name: middle\n');
    const warnings: string[] = [];
    const result = await loadCfgSource(path.join(root, 'last.cfg.yaml'), 'variant:\n  source: middle.cfg.yaml\n  modifications:\n    - xpath-remove: //Config/Remove\n    - xpath: //Config\n      Name: last\n    - xpath: //Config/Unknown\n      Value: absent\n', { warn: message => warnings.push(message) });
    assert.deepStrictEqual(await parseStringPromise(result), { Config: { Name: ['last'] } });
    assert.deepStrictEqual(warnings, ['cannot find //Config/Unknown']);
  });
  test('rejects invalid YAML, missing sources and cyclic variants', async () => {
    const file = path.join(root, 'model.cfg.yaml'), options = { warn() {} };
    await assert.rejects(loadCfgSource(file, 'variant: [', options));
    await assert.rejects(loadCfgSource(file, 'variant: {}', options), /variant.source/);
    await assert.rejects(loadCfgSource(file, 'variant:\n  source: missing.cfg', options), /ENOENT/);
    fs.writeFileSync(file, 'variant:\n  source: model.cfg.yaml');
    await assert.rejects(loadCfgSource(file, undefined, options), /Recursive CFG variant/);
  });
  test('reports unconfigured or unavailable game-data sources', async () => {
    const file = path.join(root, 'model.cfg.yaml'), text = 'variant:\n  source: ${annoRda}/data/base.cfg';
    await assert.rejects(loadCfgSource(file, text, { warn() {} }), /Game Path/);
    await assert.rejects(loadCfgSource(file, text, { warn() {}, readGame: async () => undefined }), /Missing CFG variant source/);
  });
  (toolAvailable(external, 'annomod') ? test : test.skip)('previews unsaved edits over an archived CFG and preserves authored files', async () => {
    const mod = path.join(root, 'mod'), game = path.join(root, 'game');
    fs.mkdirSync(path.join(mod, 'data'), { recursive: true }); fs.mkdirSync(game);
    const fixture = fs.readFileSync(path.join(extension, 'src/test/suite/data/models/plant-colors.gltf'));
    fs.writeFileSync(path.join(mod, 'data/building.gltf'), fixture);
    const mesh = '<Config><Name>building</Name><FileName>data/building_lod0.rdm</FileName></Config>';
    writeRda(path.join(game, 'data1.rda'), { 'data/base.cfg': `<Config><Models>${mesh}${mesh.replace('building</Name>', 'remove</Name>')}</Models></Config>` }, 3);
    const file = path.join(mod, 'model.cfg.yaml'), saved = 'variant:\n  source: missing.cfg';
    fs.writeFileSync(file, saved);
    const text = 'variant:\n  source: ${annoRda}/data/base.cfg\n  modifications:\n    - xpath-remove: //Config/Models/Config[Name="remove"]\n    - xpath: //Config/Models/Config\n      Position.y: 2.5\n';
    const result = await buildPreview(file, { roots: [mod], gamePath: game, external, cache: path.join(root, 'cache') }, text);
    assert.strictEqual(result.meshCount, 1); assert.deepStrictEqual(result.warnings, []);
    assert.deepStrictEqual(result.root.children[0].position, [0, 2.5, 0]);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), saved);
    assert.ok(!fs.existsSync(path.join(mod, 'model.cfg')));
  });
});
