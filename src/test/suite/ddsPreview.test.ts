import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Jimp = require('jimp');
import * as vscode from 'vscode';
import { prepareDdsPreview } from '../../tools/ddsPreview';
import { toolAvailable, runTool } from '../../tools/runtime';

const external = path.resolve(__dirname, '../../../external');
const nativeTest = toolAvailable(external, 'texconv') ? test : test.skip;
suite('DDS image viewer', () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno dds viewer ')); });
  teardown(() => { fs.rmSync(root, { recursive: true, force: true }); });
  test('rejects invalid headers before attempting conversion', async () => {
    await assert.rejects(prepareDdsPreview(Buffer.from('not DDS'), root, 'missing-tools'), /valid DDS header/);
  });
  test('opening a DDS selects the custom viewer by default', async () => {
    const file = vscode.Uri.file(path.join(root, 'default.dds'));
    await vscode.workspace.fs.writeFile(file, Buffer.from('not DDS'));
    await vscode.commands.executeCommand('vscode.open', file);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    try {
      assert.ok(tab?.input instanceof vscode.TabInputCustom, 'DDS should use a custom editor');
      assert.strictEqual((tab!.input as vscode.TabInputCustom).viewType, 'anno.ddsViewer');
    } finally { if (tab) { await vscode.window.tabGroups.close(tab); } }
  });
  nativeTest('decodes full-size pixels and alpha, reuses the cache and invalidates changed content', async () => {
    const bytes = Buffer.alloc(136); bytes.write('DDS '); bytes.writeUInt32LE(124, 4);
    bytes.writeUInt32LE(0x100f, 8); bytes.writeUInt32LE(1, 12); bytes.writeUInt32LE(2, 16); bytes.writeUInt32LE(8, 20);
    bytes.writeUInt32LE(32, 76); bytes.writeUInt32LE(0x41, 80); bytes.writeUInt32LE(32, 88);
    [255, 65280, 16711680, 4278190080].forEach((mask, i) => bytes.writeUInt32LE(mask, 92 + i * 4));
    bytes.writeUInt32LE(0x1000, 108); Buffer.from([190, 80, 30, 128, 40, 60, 90, 0]).copy(bytes, 128);
    const original = Buffer.from(bytes), output = await prepareDdsPreview(bytes, root, external);
    const png = await Jimp.read(output);
    assert.strictEqual(png.bitmap.width, 2); assert.strictEqual(png.bitmap.height, 1);
    assert.deepStrictEqual([...png.bitmap.data], [190, 80, 30, 128, 40, 60, 90, 0]);
    const inode = fs.statSync(output).ino;
    assert.strictEqual(await prepareDdsPreview(bytes, root, external), output);
    assert.strictEqual(fs.statSync(output).ino, inode);
    assert.deepStrictEqual(bytes, original);
    bytes[128] = 100;
    assert.notStrictEqual(await prepareDdsPreview(bytes, root, external), output);
    assert.ok(fs.readdirSync(root).every(file => file.endsWith('.png')));
  });
  nativeTest('opens BC7 textures through the bundled converter', async () => {
    const source = path.join(root, 'compressed.png');
    await new Jimp(8, 4, 0x996633ff).writeAsync(source);
    for (const format of ['BC7_UNORM', 'BC7_UNORM_SRGB']) {
      await runTool(external, 'texconv', ['-y', '--ignore-srgb', '-m', '1', '-ft', 'dds', '-f', format, '-o', root,
        ...(process.platform === 'win32' ? [] : ['--']), source]);
      const output = await prepareDdsPreview(fs.readFileSync(path.join(root, 'compressed.dds')), path.join(root, 'cache'), external);
      const png = await Jimp.read(output);
      assert.strictEqual(png.bitmap.width, 8); assert.strictEqual(png.bitmap.height, 4);
      const pixel = Jimp.intToRGBA(png.getPixelColor(0, 0));
      assert.ok(Math.abs(pixel.r - 153) <= 3 && Math.abs(pixel.g - 102) <= 3 && Math.abs(pixel.b - 51) <= 3, format);
    }
  });
});
