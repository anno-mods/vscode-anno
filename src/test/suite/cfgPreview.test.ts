/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildPreview, previewUpdates, gamePath, texturePaths, expandClosingTags } from '../../features/cfgPreview/scene';
import { runToolSync, toolAvailable } from '../../tools/runtime';
import { writeRda } from '../rdaFixture';
import * as sessions from '../../tools/annomodSession';
import { disposeAnnomodSessions } from '../../tools/annomodSession';

const extension = path.resolve(__dirname, '../../..'), external = path.join(extension, 'external');
const nativeTest = ['rdm', 'texconv', 'annomod'].every(tool => toolAvailable(external, tool as 'rdm')) ? test : test.skip;
suite('CFG preview', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno preview ')); });
  teardown(() => { disposeAnnomodSessions(); fs.rmSync(root, { recursive: true, force: true }); });
  test('normalizes references and rejects paths outside game sources', () => {
    assert.strictEqual(gamePath('data\\graphics\\model.rdm'), 'data/graphics/model.rdm');
    assert.strictEqual(gamePath('data\\\\graphics///model.rdm'), 'data/graphics/model.rdm');
    for (const invalid of ['../file', 'data/../file', '/file', 'C:\\file', 'data/\0file']) {
      assert.throws(() => gamePath(invalid));
    }
    assert.deepStrictEqual(texturePaths('data\\diff.psd'), ['data/diff.png', 'data/diff_0.dds', 'data/diff.dds']);
  });
  test('expands game closing tags without changing CDATA or comments', () => {
    assert.strictEqual(expandClosingTags('<Prop><!-- </> --><Name><![CDATA[</>]]></></>'),
      '<Prop><!-- </> --><Name><![CDATA[</>]]></Name></Prop>');
  });
  nativeTest('reads archived mesh and DDS, keeps slots and prop transforms, invalidates changed content', async () => {
    const source = path.join(root, 'triangle.gltf'), rdm = path.join(root, 'triangle.rdm');
    const fixture = JSON.parse(fs.readFileSync(path.join(extension, 'src/test/suite/data/models/plant-colors.gltf'), 'utf8'));
    fixture.materials = [{}, {}];
    const primitive = fixture.meshes[0].primitives[0];
    fixture.meshes[0].primitives = [{ ...primitive, material: 0 }, { ...primitive, material: 1 }];
    fs.writeFileSync(source, JSON.stringify(fixture));
    runToolSync(external, 'rdm', ['-i', source, '-o', rdm, '-g', 'P4h_N4b_G4b_B4b_T2h']);
    // Independent 1x1 uncompressed RGBA DDS.
    const dds = Buffer.alloc(132); dds.write('DDS '); dds.writeUInt32LE(124, 4);
    dds.writeUInt32LE(0x1007, 8); dds.writeUInt32LE(1, 12); dds.writeUInt32LE(1, 16);
    dds.writeUInt32LE(32, 76); dds.writeUInt32LE(0x41, 80); dds.writeUInt32LE(32, 88);
    [255, 65280, 16711680, 4278190080].forEach((mask, i) => dds.writeUInt32LE(mask, 92 + i * 4));
    dds.writeUInt32LE(0x1000, 108); Buffer.from([190, 80, 30, 255]).copy(dds, 128);
    const material = '<Config><cModelDiffTex>data/diff.psd</cModelDiffTex></Config>';
    const cfg = `<Config><Models><Config><FileName>data/triangle.rdm</FileName><Materials>${material}${material}</Materials></Config></Models></Config>`;
    const game = path.join(root, 'game'), mod = path.join(root, 'mod'), cache = path.join(root, 'cache');
    fs.mkdirSync(mod); fs.mkdirSync(game);
    writeRda(path.join(game, 'data1.rda'), { 'data/triangle.rdm': fs.readFileSync(rdm), 'data/diff_0.dds': dds, 'data/prop.prp': cfg.replace(/data\/diff.psd/g, 'data/prop_diff.psd'), 'data/simple.prp': '<Prop><MeshFileName>data/triangle.rdm</><Materials><Material><cModelDiffTex>data/diff.psd</></></></>' }, 3);
    const file = path.join(mod, 'model.cfg');
    fs.writeFileSync(file, cfg.replace('</Models>', `</Models><Files><Config><FileName>data/prop.prp</FileName><Transformer><Config><ConfigType>ORIENTATION_TRANSFORM</ConfigType><Position.x>2</Position.x><Scale>3</Scale></Config></Transformer></Config></Files>`));
    const options = { roots: [mod], gamePath: game, external, cache };
    const first = await buildPreview(file, options), model = first.root.children[0];
    assert.strictEqual(first.meshCount, 2); assert.deepStrictEqual(first.warnings, []);
    assert.deepStrictEqual(first.root.children[1].position, [-2, 0, 0]);
    assert.deepStrictEqual(first.root.children[1].scale, [3, 3, 3]);
    assert.strictEqual(model.materials!.length, 2);
    const image = model.materials![0].texture!;
    assert.ok(fs.readFileSync(image).subarray(1, 4).equals(Buffer.from('PNG')));
    const glb = fs.readFileSync(model.mesh!);
    const document = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)).trim());
    assert.deepStrictEqual(document.meshes[0].primitives.map((p: any) => p.material), [0, 1]);
    const inode = fs.statSync(model.mesh!).ino;
    const second = await buildPreview(file, options);
    assert.strictEqual(second.root.children[0].mesh, model.mesh);
    assert.strictEqual(fs.statSync(model.mesh!).ino, inode);
    // A mod's PNG source takes precedence over the archived texture variant.
    fs.mkdirSync(path.join(mod, 'data'));
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(mod, 'data/diff.png'), png);
    const prop = await buildPreview(file, options, '<Config><PropContainers><Config><Props><Config><FileName>data/simple.prp</FileName></Config></Props></Config></PropContainers></Config>');
    assert.strictEqual(prop.meshCount, 1); assert.deepStrictEqual(prop.warnings, []);
    assert.strictEqual(prop.root.children[0].children[0].children[0].gray, true);
    assert.deepStrictEqual(prop.root.children[0].children[0].children[0].materials, []);
    const third = await buildPreview(file, options);
    assert.notStrictEqual(third.root.children[0].materials![0].texture, image);
    // The iterator must stop before even resolving the prop's definition until
    // its consumer resumes it after the main scene has been drawn.
    const reads: string[] = [], original = sessions.readSessionFile;
    (sessions as any).readSessionFile = async (external: string, source: string, relative: string) => {
      reads.push(relative); return original(external, source, relative);
    };
    try {
      const updates = previewUpdates(file, options);
      const initial = await updates.next();
      assert.strictEqual(initial.value.type, 'main');
      if (initial.value.type !== 'main') { throw new Error('Expected main scene'); }
      assert.strictEqual(initial.value.scene.meshCount, 1);
      assert.strictEqual(initial.value.scene.root.children.length, 1);
      assert.strictEqual(initial.value.propsPending, true);
      assert.ok(!reads.includes('data/prop.prp'));
      assert.ok(reads.every(name => !/\.(?:dds|png|psd)$/i.test(name)), 'Diffuse reads must wait for first paint');
      assert.strictEqual((await updates.next()).value.type, 'outline');
      assert.strictEqual((await updates.next()).value.type, 'materials');
      const added = await updates.next();
      assert.strictEqual(added.value.type, 'prop');
      if (added.value.type !== 'prop') { throw new Error('Expected prop update'); }
      assert.strictEqual(added.value.parentId, initial.value.scene.root.id);
      const gray = added.value.node!.children[0].children[0];
      assert.strictEqual(gray.gray, true); assert.deepStrictEqual(gray.materials, []);
      assert.deepStrictEqual(added.value.warnings, []);
      assert.ok(reads.includes('data/prop.prp'));
      assert.ok(reads.every(name => !name.includes('prop_diff')));
      assert.strictEqual((await updates.next()).value.type, 'complete');
      await updates.return(undefined);
      reads.length = 0;
      const cancelled = previewUpdates(file, options);
      await cancelled.next(); await cancelled.return(undefined);
      assert.ok(!reads.includes('data/prop.prp'));
    } finally { (sessions as any).readSessionFile = original; }
    assert.ok(fs.readdirSync(cache).every(name => !name.startsWith('.stage-')));
  });
  test('resolves named parts from a shared glTF and keeps their caches separate', async () => {
    const folder = path.join(root, 'data/hotel'); fs.mkdirSync(folder, { recursive: true });
    const fixture = JSON.parse(fs.readFileSync(path.join(extension, 'src/test/suite/data/models/plant-colors.gltf'), 'utf8'));
    fixture.meshes = [fixture.meshes[0], JSON.parse(JSON.stringify(fixture.meshes[0]))];
    fixture.nodes = [{ name: '_main_lod0', mesh: 0 }, { name: '_leftwing_lod0', mesh: 1 }];
    fs.writeFileSync(path.join(folder, 'hotel.gltf'), JSON.stringify(fixture));
    const file = path.join(folder, 'hotel.cfg');
    fs.writeFileSync(file, '<Config><Models>' + ['main', 'leftwing'].map(part =>
      `<Config><FileName>data/hotel/rdm/hotel_${part}_lod0.rdm</FileName><Transformer><Config><ConfigType>ORIENTATION_TRANSFORM</ConfigType><Position.x>2</Position.x><Position.z>3</Position.z><Rotation.y>0.6</Rotation.y><Rotation.w>0.8</Rotation.w></Config></Transformer></Config>`).join('') + '</Models></Config>');
    const result = await buildPreview(file, { roots: [root], external: path.join(root, 'no-tools'), cache: path.join(root, 'cache') });
    assert.deepStrictEqual(result.warnings, []); assert.strictEqual(result.meshCount, 2);
    assert.notStrictEqual(result.root.children[0].mesh, result.root.children[1].mesh);
    for (const [i, node] of result.root.children.entries()) {
      const bytes = fs.readFileSync(node.mesh!);
      const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)).trim());
      assert.strictEqual(gltf.nodes[0].name, i ? '_leftwing_lod0' : '_main_lod0');
      assert.deepStrictEqual(node.position, [-2, 0, 3]);
      assert.deepStrictEqual(node.rotation, [0, -0.6, 0, 0.8]);
    }
  });
  test('uses authored glTF LOD0 directly, keeping transforms and ignoring missing images', async () => {
    const folder = path.join(root, 'data/building'); fs.mkdirSync(folder, { recursive: true });
    const fixture = JSON.parse(fs.readFileSync(path.join(extension, 'src/test/suite/data/models/plant-colors.gltf'), 'utf8'));
    fixture.meshes[0].name = 'authored mesh';
    fixture.meshes.unshift({ name: 'decoy', primitives: [] });
    fixture.nodes = [{ name: 'parent', translation: [3, 4, 5], children: [1, 2] },
      { name: 'model_lod0', mesh: 1, translation: [0, 2, 0], scale: [2, 3, 4], skin: 0 },
      { name: 'unrelated helper', mesh: 0 }];
    fixture.scenes = [{ nodes: [0] }];
    fixture.meshes[1].primitives.push({ ...fixture.meshes[1].primitives[0], material: 9 });
    fixture.images = [{ uri: 'does-not-exist.png' }];
    fs.writeFileSync(path.join(folder, 'building.gltf'), JSON.stringify(fixture));
    const file = path.join(folder, 'building.cfg');
    fs.writeFileSync(file, '<Config><Models><Config><FileName>data/building/rdm/building_lod0.rdm</FileName></Config></Models></Config>');
    fs.mkdirSync(path.join(folder, 'rdm'));
    fs.writeFileSync(path.join(folder, 'rdm/building_lod0.rdm'), 'invalid built model; source must win');
    const sourceBytes = Buffer.from(fixture.buffers[0].uri.split(',')[1], 'base64');
    fixture.buffers[0].uri = 'mesh.bin';
    fs.writeFileSync(path.join(folder, 'mesh.bin'), sourceBytes);
    fs.writeFileSync(path.join(folder, 'building.gltf'), JSON.stringify(fixture));
    const options = { roots: [root], external: path.join(root, 'no-native-tools'), cache: path.join(root, 'cache') };
    const preview = await buildPreview(file, options);
    assert.strictEqual(preview.meshCount, 1); assert.deepStrictEqual(preview.warnings, []);
    const result = preview.root.children[0].mesh!, bytes = fs.readFileSync(result);
    const document = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)).trim());
    assert.strictEqual(document.meshes.length, 1);
    assert.strictEqual(document.nodes.length, 2);
    assert.deepStrictEqual(document.nodes[0].translation, [3, 4, 5]);
    assert.deepStrictEqual(document.nodes[1].translation, [0, 2, 0]);
    assert.deepStrictEqual(document.nodes[1].scale, [2, 3, 4]);
    assert.strictEqual(document.nodes[1].skin, undefined);
    assert.deepStrictEqual(document.meshes[0].primitives.map((p: any) => p.material), [0, 1]);
    assert.strictEqual(document.images, undefined);
    assert.strictEqual(document.meshes[0].primitives[0].attributes.COLOR_0, undefined);
    assert.ok(document.buffers[0].byteLength < sourceBytes.length);
    sourceBytes.writeFloatLE(2, 0); fs.writeFileSync(path.join(folder, 'mesh.bin'), sourceBytes);
    const changed = await buildPreview(file, options);
    assert.notStrictEqual(changed.root.children[0].mesh, result);
    assert.ok(fs.readdirSync(options.cache).every(name => name.endsWith('.glb')));
  });
});
