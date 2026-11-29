/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GltfConverter } from '../../builder/converter/gltf';
import { runToolSync, toolAvailable } from '../../tools/runtime';

const extension = path.resolve(__dirname, '../../..');
const external = process.env.ANNO_MODEL_TOOLS || path.join(extension, 'external');
const fixture = path.join(extension, 'src/test/suite/data/models/plant-colors.gltf');
const nativeTest = toolAvailable(external, 'rdm') ? test : test.skip;

function modelFixture() { return JSON.parse(fs.readFileSync(fixture, 'utf8')); }

/** Add a separate buffer to a fixture without changing its embedded mesh data. */
function accessor(gltf: any, data: Buffer, type: string, componentType: number, count: number, extra: object = {}) {
  const buffer = gltf.buffers.push({ uri: 'data:application/octet-stream;base64,' + data.toString('base64'), byteLength: data.length }) - 1;
  const view = gltf.bufferViews.push({ buffer, byteLength: data.length }) - 1;
  return gltf.accessors.push({ bufferView: view, componentType, type, count, ...extra }) - 1;
}
function floats(values: number[]) {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => data.writeFloatLE(value, i * 4));
  return data;
}
function animatedModelFixture() {
  const gltf = modelFixture();
  const attributes = gltf.meshes[0].primitives[0].attributes;
  attributes.JOINTS_0 = accessor(gltf, Buffer.from([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]), 'VEC4', 5121, 3);
  attributes.WEIGHTS_0 = accessor(gltf, floats([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 'VEC4', 5126, 3);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  gltf.skins = [{ joints: [2, 3, 4], inverseBindMatrices: accessor(gltf, floats([...identity, ...identity, ...identity]), 'MAT4', 5126, 3) }];
  gltf.nodes = [{ name: 'Animated mesh', mesh: 0, skin: 0 }, { name: 'Armature', children: [2] },
    { name: 'Root', children: [3, 4] }, { name: 'Left' }, { name: 'Right' }];
  gltf.scenes = [{ nodes: [0, 1] }];
  gltf.animations = [{ name: 'move', channels: [{ sampler: 0, target: { node: 2, path: 'translation' } }],
    samplers: [{ input: accessor(gltf, floats([0, 0.5, 1]), 'SCALAR', 5126, 3, { min: [0], max: [1] }),
      output: accessor(gltf, floats([0, 0, 0, 0, 0.5, 0, 0, 1, 0]), 'VEC3', 5126, 3), interpolation: 'LINEAR' }] }];
  return gltf;
}
function glbDocument(file: string) {
  const data = fs.readFileSync(file);
  assert.strictEqual(data.toString('ascii', 0, 4), 'glTF');
  return JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)).trim());
}
function meshData(file: string) {
  const data = fs.readFileSync(file);
  assert.strictEqual(data.toString('hex', 0, 4), '52444d01');
  const header = data.readUInt32LE(16);
  const metadata = data.readUInt32LE(header + 4);
  assert.ok(metadata > 0);
  const vertex = data.readUInt32LE(metadata + 12);
  return { data, vertex, count: data.readUInt32LE(vertex - 8), stride: data.readUInt32LE(vertex - 4) };
}

suite('native model conversions', () => {
  let root: string;
  suiteSetup(() => {
    if (process.env.CI) { assert.ok(toolAvailable(external, 'rdm'), 'CI requires the unified rdm4 binary'); }
    if (toolAvailable(external, 'rdm')) {
      assert.strictEqual(runToolSync(external, 'rdm', ['--version'], { encoding: 'utf8' }).trim(), 'rdm4-bin 0.12.0-alpha.1-jakob1');
    }
  });
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno models with spaces ')); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  async function convert(name: string, document: any, options: object = {}) {
    const source = path.join(root, 'source folder');
    const output = path.join(root, 'output folder');
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, name), JSON.stringify(document));
    const errors: string[] = [];
    const converter = new GltfConverter();
    converter.init({ log() {}, warn() {}, error(message) { errors.push(message); } }, relative =>
      relative === './external' ? external : path.resolve(extension, relative));
    assert.strictEqual(await converter.run([name], source, output, {
      cache: path.join(root, 'cache folder'), converterOptions: { lods: 0, ...options }
    }), true, errors.join('\n'));
    return output;
  }

  nativeTest('one upstream binary converts ordinary models both ways and preserves material groups', async () => {
    const gltf = modelFixture();
    gltf.materials = [{}, {}];
    const primitive = gltf.meshes[0].primitives[0];
    gltf.meshes[0].primitives = [{ ...primitive, material: 0 }, { ...primitive, material: 1 }];
    const output = await convert('ordinary model.gltf', gltf);
    const rdm = path.join(output, 'ordinary model.rdm');
    assert.strictEqual(meshData(rdm).stride, 24);
    const glb = path.join(output, 'ordinary model.glb');
    runToolSync(external, 'rdm', ['-i', rdm, '-o', glb], { stdio: 'pipe' });
    const result = glbDocument(glb);
    assert.strictEqual(result.meshes[0].primitives.length, 2);
    assert.deepStrictEqual(result.meshes[0].primitives.map((p: any) => p.material), [0, 1]);
    const second = path.join(output, 'roundtrip.rdm');
    runToolSync(external, 'rdm', ['-i', glb, '-g', 'P4h_N4b_G4b_B4b_T2h', '-o', second], { stdio: 'pipe' });
    assert.strictEqual(meshData(second).count, meshData(rdm).count);
  });

  nativeTest('plants use two distinct vertex color channels without a second executable', async () => {
    const output = await convert('native plant.gltf', modelFixture(), { plantPattern: 'plant' });
    const { data, vertex, count, stride } = meshData(path.join(output, 'native plant.rdm'));
    assert.strictEqual(count, 3);
    assert.strictEqual(stride, 32);
    const expected = [[255, 0, 0, 255, 16, 32, 48, 64], [0, 255, 0, 128, 80, 96, 112, 128], [0, 0, 255, 64, 144, 160, 176, 192]];
    for (let i = 0; i < count; i++) { assert.deepStrictEqual([...data.subarray(vertex + i * stride + 24, vertex + (i + 1) * stride)], expected[i]); }
  });

  nativeTest('LOD selection exports the matching meshes', async () => {
    const gltf = modelFixture();
    gltf.meshes = [{ ...gltf.meshes[0], name: 'tree_lod0' }, { ...gltf.meshes[0], name: 'tree_lod1' }];
    gltf.nodes = [{ mesh: 0 }, { mesh: 1 }];
    gltf.scenes = [{ nodes: [0, 1] }];
    const output = await convert('lod model.gltf', gltf, { lods: 3 });
    assert.ok(fs.existsSync(path.join(output, 'lod model_lod0.rdm')));
    assert.ok(fs.existsSync(path.join(output, 'lod model_lod1.rdm')));
    assert.ok(!fs.existsSync(path.join(output, 'lod model_lod2.rdm')));
  });

  nativeTest('animated models export a skeleton and animation that can be read back together', async () => {
    const output = await convert('animated model.gltf', animatedModelFixture(), { animPath: 'animations' });
    const rdm = path.join(output, 'animated model.rdm');
    const animation = path.join(output, 'animations/Armature.rdm');
    assert.strictEqual(meshData(rdm).stride, 28);
    assert.ok(fs.statSync(animation).size > 0);
    const glb = path.join(output, 'animated model.glb');
    runToolSync(external, 'rdm', ['-i', rdm, '-o', glb, '-s', '-a', '-m', animation], { stdio: 'pipe' });
    const document = glbDocument(glb);
    // Upstream promotes the armature parent into the skeleton as well.
    assert.strictEqual(document.skins[0].joints.length, 4);
    const names = document.skins[0].joints.map((index: number) => document.nodes[index].name);
    for (const name of ['Root', 'Left', 'Right']) { assert.ok(names.includes(name)); }
    assert.ok(document.animations.length > 0);
  });
});
