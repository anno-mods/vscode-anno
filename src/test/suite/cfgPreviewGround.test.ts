/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { constructionOutlines } from '../../features/cfgPreview/ground';
import { loadCfgInfo } from '../../features/cfgPreview/source';
import { buildPreview, previewUpdates } from '../../features/cfgPreview/scene';

const polygon = (points: number[][]) => `<BuildBlocker>${points.map(([x, z]) => `<Position><xf>${x}</xf><zf>${z}</zf></Position>`).join('')}</BuildBlocker>`;
suite('CFG preview ground and construction area', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno ground preview ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });
  test('orders legacy rectangular corners and preserves concave polygon boundaries', () => {
    const concave = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]];
    const result = constructionOutlines(`<Info>${polygon([[-2, 2], [2, 2], [-2, -2], [2, -2]])}${polygon(concave)}<BuildBlocker><Position><xf>bad</xf></Position></BuildBlocker></Info>`);
    assert.deepStrictEqual(result, [[[-2, -2], [2, -2], [2, 2], [-2, 2]], concave]);
  });
  test('inherits YAML source IFO edits, but prefers a variant-specific IFO', async () => {
    const original = `<Info>${polygon([[-1, -1], [1, -1], [1, 1], [-1, 1]])}</Info>`;
    fs.writeFileSync(path.join(root, 'base.ifo'), original);
    const file = path.join(root, 'variant.cfg.yaml');
    const text = 'variant:\n  source: base.cfg\n  ifo:\n    - xpath: //Info/BuildBlocker/Position[xf="1"]\n      xf: 2\n';
    const result = await loadCfgInfo(file, text, { warn() {} });
    assert.ok(constructionOutlines(result!)[0].some(p => p[0] === 2));
    fs.writeFileSync(path.join(root, 'variant.ifo'), original);
    assert.strictEqual(await loadCfgInfo(file, text, { warn() {} }), original);
  });
  test('reads inherited construction polygons through the archive source callback', async () => {
    const paths: string[] = [];
    const result = await loadCfgInfo(path.join(root, 'variant.cfg.yaml'), 'variant:\n  source: ${annoRda}/data/base.cfg', {
      warn() {}, readGame: async file => { paths.push(file); return Buffer.from(`<Info>${polygon([[0, 0], [2, 0], [2, 2]])}</Info>`); }
    });
    assert.deepStrictEqual(paths, ['data/base.ifo']);
    assert.strictEqual(constructionOutlines(result!).length, 1);
  });
  test('classifies foliage without hiding ordinary props in power-plant folders', async () => {
    const fixtures = [['data/props/vegetation/bush', 'foliage.prp'], ['data/power_plant/electric_lamp', 'lamp.prp']];
    for (const [stem, name] of fixtures) {
      fs.mkdirSync(path.dirname(path.join(root, stem)), { recursive: true });
      fs.copyFileSync(path.resolve(__dirname, '../../../src/test/suite/data/models/plant-colors.gltf'), path.join(root, stem + '.gltf'));
      fs.writeFileSync(path.join(root, name), `<Prop><MeshFileName>${stem}_lod0.rdm</MeshFileName></Prop>`);
    }
    const file = path.join(root, 'model.cfg');
    fs.writeFileSync(file, `<Config><Files>${fixtures.map(([, name]) => `<Config><FileName>${name}</FileName></Config>`).join('')}</Files></Config>`);
    const result = await buildPreview(file, { roots: [root], cache: path.join(root, 'cache'), external: path.join(root, 'missing-tools') });
    const models: any[] = [], visit = (node: any) => { if (node.mesh) { models.push(node); } node.children.forEach(visit); };
    visit(result.root);
    assert.deepStrictEqual(models.map(node => node.foliage), [true, false]);
    assert.ok(models.every(node => node.gray && !node.materials.length));
  });
  test('paints geometry before texture reads and resolves authored decal PNGs and IFO dependencies', async () => {
    const data = path.join(root, 'data'); fs.mkdirSync(data);
    fs.copyFileSync(path.resolve(__dirname, '../../../src/test/suite/data/models/plant-colors.gltf'), path.join(data, 'building.gltf'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(data, 'ground.png'), png);
    const cfg = '<Config><Models><Config><FileName>data/building_lod0.rdm</FileName></Config></Models><Decals><Config><Type>Terrain</Type><Extents.x>2</Extents.x><Extents.z>3</Extents.z><Materials><Config><cModelDiffTex>data\\\\maps\\\\ground.psd</cModelDiffTex></Config></Materials></Config></Decals></Config>';
    const file = path.join(root, 'model.cfg'); fs.writeFileSync(file, cfg);
    fs.writeFileSync(path.join(root, 'model.ifo'), `<Info>${polygon([[-2, 3], [2, 3], [-2, -3], [2, -3]])}</Info>`);
    const dependencies: string[] = [];
    const options = { roots: [root], cache: path.join(root, 'cache'), external: path.join(root, 'missing-tools'), dependency: (file: string) => dependencies.push(file) };
    const updates = previewUpdates(file, options), main = (await updates.next()).value;
    assert.strictEqual(main.type, 'main');
    assert.ok(dependencies.every(file => !file.endsWith('.png') && !file.endsWith('.ifo')), 'No image or IFO reads before first paint');
    const decal = main.scene.root.children.find((n: any) => n.decal);
    assert.deepStrictEqual(decal.decal.extents, [2, 3]);
    assert.deepStrictEqual(decal.decal.texCoords, [0, 0, 1, 1]);
    assert.strictEqual(decal.position[1], 0.002);
    assert.ok(decal.materials.every((m: any) => !m.texture));
    const rest = []; for await (const update of updates) { rest.push(update); }
    assert.ok(rest.some(update => update.type === 'outline' && update.polygons.length === 1));
    assert.ok(rest.some(update => update.type === 'materials' && update.nodeId === decal.id && update.materials[0].texture));
    assert.ok(dependencies.includes(path.join(data, 'ground.png')));
    assert.ok(dependencies.includes(path.join(root, 'model.ifo')));
    const collected = await buildPreview(file, options);
    assert.strictEqual(collected.construction!.length, 1); assert.deepStrictEqual(collected.warnings, []);
  });
});
