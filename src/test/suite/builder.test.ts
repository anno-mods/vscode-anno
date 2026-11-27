/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ModBuilder } from '../../builder';

suite('builder configuration', () => {
  let root: string;
  let errors: string[];
  let builder: ModBuilder;

  setup(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-builder-'));
    errors = [];
    builder = new ModBuilder({ log() {}, warn() {}, error(message) { errors.push(message); } },
      relative => path.resolve(__dirname, '../../..', relative), { annoMods: path.join(root, 'out'), annoRda: '' });
  });

  teardown(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeMod(folder: string, configuration: object) {
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'modinfo.json');
    fs.writeFileSync(file, JSON.stringify({ ModID: 'test', converter: [], ...configuration }));
    return file;
  }

  for (const src of ['src', '.', ['src', 'shared'], [], '', null]) {
    test(`rejects configured src ${JSON.stringify(src)} before writing output`, async () => {
      const file = writeMod(root, { src });
      const output = path.join(root, 'output');

      assert.strictEqual(await builder.build(file, output), false);
      assert.ok(errors.some(message => message.includes('`src` setting is no longer supported') && message.includes('remove `src`')));
      assert.ok(!fs.existsSync(output));
      assert.ok(!fs.existsSync(path.join(root, '.modcache')));
    });
  }

  test('builds from the mod folder when src is absent', async () => {
    const file = writeMod(root, { converter: [{ action: 'static', pattern: 'data/**/*.txt' }] });
    fs.mkdirSync(path.join(root, 'data'));
    fs.writeFileSync(path.join(root, 'data/example.txt'), 'example');
    const output = path.join(root, 'output');

    assert.strictEqual(await builder.build(file, output), true);
    assert.strictEqual(fs.readFileSync(path.join(output, 'data/example.txt'), 'utf8'), 'example');
    assert.deepStrictEqual(errors, []);
  });

  test('fails the parent build when a bundled mod configures src', async () => {
    const file = writeMod(root, { Development: { Bundle: ['./child'] } });
    writeMod(path.join(root, 'child'), { src: 'src' });
    const output = path.join(root, 'output');

    assert.strictEqual(await builder.build(file, output), false);
    assert.ok(errors.some(message => message.includes('`src` setting is no longer supported')));
    assert.ok(!fs.existsSync(path.join(output, 'child')));
  });
});
