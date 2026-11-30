import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Jimp = require('jimp');
import * as dds from '../../tools/dds';
import * as logger from '../../utils/logger';
import { toolAvailable } from '../../tools/runtime';

const external = path.resolve(__dirname, '../../../external');

suite('portable texture conversion', () => {
  let root: string;
  suiteSetup(() => {
    if (process.env.CI) {
      assert.ok(toolAvailable(external, 'annotex'), 'CI requires the native annotex encoder');
      assert.ok(toolAvailable(external, 'texconv'), 'CI requires the native texconv decoder');
    }
  });
  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno textures '));
    dds.init(external);
  });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));

  const canRoundTrip = toolAvailable(external, 'annotex') && toolAvailable(external, 'texconv');

  for (const [input, output] of [['test.png', 'test'], ['test_mask.png', 'test_mask'],
    ['test_rga.png', 'test_norm'], ['test_r_a.png', 'test_metal'], ['test_r_a+b.png', 'test_metal']]) {
    for (const lods of [0, 3]) {
      (toolAvailable(external, 'annotex') ? test : test.skip)(`${input}, ${lods} LODs`, async () => {
        const source = path.join(root, 'input with spaces', input);
        const target = path.join(root, 'output with spaces');
        fs.mkdirSync(path.dirname(source));
        fs.mkdirSync(target);
        await new Jimp(16, 8, 0x5078c8a0).writeAsync(source);
        const outputs = dds.convertToTexture(source, target, dds.TextureFormat.unknown, lods);
        assert.ok(Array.isArray(outputs));
        const expected = Array.from({ length: lods || 1 }, (_, lod) => `${output}${lods ? '_' + lod : ''}.dds`);
        assert.deepStrictEqual(outputs, expected);
        for (const file of expected) {
          const data = fs.readFileSync(path.join(target, file));
          assert.strictEqual(data.toString('ascii', 0, 4), 'DDS ');
          assert.strictEqual(data.toString('ascii', 84, 88), input.endsWith('_mask.png') ? 'DXT1' : 'DX10');
          if (canRoundTrip) {
            const decodedFolder = path.join(root, 'decoded with spaces');
            fs.mkdirSync(decodedFolder, { recursive: true });
            const decodedPath = path.join(decodedFolder, path.parse(file).name + '.png');
            fs.writeFileSync(decodedPath, 'old output must be overwritten');
            assert.strictEqual(dds.convertToImage(path.join(target, file), decodedFolder), true);
            const image = await Jimp.read(decodedPath);
            const lod = expected.indexOf(file);
            assert.strictEqual(image.bitmap.width, 16 >> lod);
            assert.strictEqual(image.bitmap.height, 8 >> lod);
            const pixel = Jimp.intToRGBA(image.getPixelColor(0, 0));
            const channels = input.endsWith('_mask.png') ? [80, 120, 200, 255]
              : input.endsWith('_rga.png') ? [80, 120, 0, 200]
              : input.includes('_r_a') ? [80, 80, 80, 200] : [80, 120, 200, 160];
            [pixel.r, pixel.g, pixel.b, pixel.a].forEach((value, index) => {
              assert.ok(Math.abs(value - channels[index]) <= 8, `${file}: channel ${index}: ${value} vs ${channels[index]}`);
            });
          }
        }
      });
    }
  }

  // Build independent DDS samples so decoding tests do not rely on annotex's writer.
  function sample(format: number | 'DXT5' | 'RGBA', payload: Buffer, width = 3, height = 2) {
    const dx10 = typeof format === 'number';
    const header = Buffer.alloc(dx10 ? 148 : 128);
    header.write('DDS ');
    header.writeUInt32LE(124, 4);
    header.writeUInt32LE(0x1007, 8);
    header.writeUInt32LE(height, 12);
    header.writeUInt32LE(width, 16);
    header.writeUInt32LE(1, 28);
    header.writeUInt32LE(32, 76);
    header.writeUInt32LE(0x1000, 108);
    if (format === 'RGBA') {
      header.writeUInt32LE(0x41, 80);
      header.writeUInt32LE(32, 88);
      [0xff, 0xff00, 0xff0000, 0xff000000].forEach((mask, i) => header.writeUInt32LE(mask, 92 + i * 4));
    } else {
      header.writeUInt32LE(4, 80);
      header.write(dx10 ? 'DX10' : 'DXT5', 84);
      if (dx10) {
        header.writeUInt32LE(format as number, 128);
        header.writeUInt32LE(3, 132); // TEXTURE2D
        header.writeUInt32LE(1, 140); // arraySize
      }
    }
    return Buffer.concat([header, payload]);
  }

  for (const format of ['DXT5', 77, 83, 'RGBA', 28] as const) {
    (toolAvailable(external, 'texconv') ? test : test.skip)(`decodes independent ${format} DDS with partial blocks and RGBA channels`, async () => {
      let payload: Buffer;
      let expected: number[];
      if (format === 'RGBA' || format === 28) {
        expected = [40, 100, 180, 128];
        payload = Buffer.from(Array.from({ length: 6 }, () => expected).flat());
      } else if (format === 83) {
        payload = Buffer.alloc(16);
        payload[0] = 64;
        payload[8] = 192;
        expected = [64, 192, 0, 255];
      } else {
        payload = Buffer.alloc(16);
        payload[0] = 128;
        payload.writeUInt16LE(0xf800, 8);
        expected = [255, 0, 0, 128];
      }
      const source = path.join(root, 'independent.dds');
      fs.writeFileSync(source, sample(format, payload));
      assert.strictEqual(dds.convertToImage(source, root), true);
      const image = await Jimp.read(path.join(root, 'independent.png'));
      assert.strictEqual(image.bitmap.width, 3);
      assert.strictEqual(image.bitmap.height, 2);
      for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 3; x++) {
          const pixel = Jimp.intToRGBA(image.getPixelColor(x, y));
          assert.deepStrictEqual([pixel.r, pixel.g, pixel.b, pixel.a], expected);
        }
      }
    });
  }

  (toolAvailable(external, 'texconv') ? test : test.skip)('rejects malformed and truncated DDS without producing PNG', () => {
    logger.set({ ...logger.DEFAULT_LOGGER, error: () => {} });
    try {
      for (const content of [Buffer.from('invalid DDS'), sample(98, Buffer.alloc(0))]) {
        const source = path.join(root, 'broken.dds');
        fs.writeFileSync(source, content);
        assert.strictEqual(dds.convertToImage(source, root), false);
        assert.ok(!fs.existsSync(path.join(root, 'broken.png')));
      }
    } finally {
      logger.set(logger.DEFAULT_LOGGER);
    }
  });
});
