/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ModBuilder } from '../../builder';
import * as curltar from '../../tools/curltar';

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

  for (const content of ['', 'null', '[]', '42', '{"ModID":"test","converter":[]']) {
    test(`rejects invalid metadata ${JSON.stringify(content)} before writing output`, async () => {
      const file = path.join(root, 'modinfo.json');
      fs.writeFileSync(file, content);
      const output = path.join(root, 'output');

      assert.strictEqual(await builder.build(file, output), false);
      assert.ok(errors.some(message => message.includes('Errors in modinfo.json')));
      assert.ok(!fs.existsSync(output));
      assert.ok(!fs.existsSync(path.join(root, '.modcache')));
    });
  }

  test('accepts JSONC comments and trailing commas', async () => {
    const file = path.join(root, 'modinfo.jsonc');
    fs.writeFileSync(file, '{ // build configuration\n"ModID":"test", "converter":[], }');
    assert.strictEqual(await builder.build(file, path.join(root, 'output')), true);
    assert.deepStrictEqual(errors, []);
  });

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

  test('uses distinct mod folder names as fallback deployment names', async () => {
    for (const name of ['first-mod', 'second-mod']) {
      const folder = path.join(root, 'mods', name);
      const file = writeMod(folder, { converter: [{ action: 'static', pattern: 'data/**/*.txt' }] });
      fs.mkdirSync(path.join(folder, 'data'));
      fs.writeFileSync(path.join(folder, 'data/example.txt'), name);

      assert.strictEqual(await builder.build(file), true);
    }

    for (const name of ['first-mod', 'second-mod']) {
      assert.strictEqual(fs.readFileSync(path.join(root, 'out', name, 'data/example.txt'), 'utf8'), name);
    }
    assert.ok(!fs.existsSync(path.join(root, 'out/mods')));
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

  for (const existingFolder of [false, true]) {
    test(`fails cleanly for a ${existingFolder ? 'bundle without metadata' : 'missing bundle folder'}`, async () => {
      const file = writeMod(root, { Development: { Bundle: ['./child'] } });
      if (existingFolder) {
        fs.mkdirSync(path.join(root, 'child'));
      }
      const output = path.join(root, 'output');

      assert.strictEqual(await builder.build(file, output), false);
      assert.ok(errors.some(message => message.includes('cannot bundle ./child')));
      assert.ok(!fs.existsSync(path.join(output, 'child')));
    });
  }

  test('fails cleanly for a missing metadata file', async () => {
    const output = path.join(root, 'output');
    assert.strictEqual(await builder.build(path.join(root, 'modinfo.json'), output), false);
    assert.ok(errors.some(message => message.includes('Errors in modinfo.json')));
    assert.ok(!fs.existsSync(output));
  });

  for (const game of [7, 8]) {
    for (const explicitBundle of [false, true]) {
      test(`Anno ${game}: deploys a URL dependency${explicitBundle ? ' also listed as an explicit bundle' : ''}`, async () => {
        const url = 'https://example.com/v1/shared-resources.zip?token=example';
        const file = writeMod(root, {
          Anno: game, Category: { English: 'Test' }, ModName: { English: 'Example' },
          converter: [{ action: 'modinfo' }],
          ...(game === 8 ? { Dependencies: { Require: [url, 'existing-mod'] } } : { ModDependencies: [url, 'existing-mod'] }),
          ...(explicitBundle ? { Development: { Bundle: [url] } } : {})
        });
        const source = fs.readFileSync(file, 'utf8');
        const output = path.join(root, 'output');
        const downloads: string[] = [];
        const extractions: string[] = [];
        const original = { downloadFile: curltar.downloadFile, extractZip: curltar.extractZip };
        Object.assign(curltar, {
          downloadFile(sourceUrl: string, target: string) {
            downloads.push(sourceUrl);
            assert.ok(target.endsWith('shared-resources-v1.zip'));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, 'test archive');
          },
          extractZip(archive: string, target: string) {
            assert.strictEqual(fs.readFileSync(archive, 'utf8'), 'test archive');
            extractions.push(archive);
            writeMod(path.join(target, 'downloaded-mod'), { ModID: 'shared-resources', Anno: game });
          }
        });
        try {
          assert.strictEqual(await builder.build(file, output), true);
        }
        finally {
          Object.assign(curltar, original);
        }

        assert.deepStrictEqual(downloads, [url]);
        assert.strictEqual(extractions.length, 1);
        assert.ok(fs.existsSync(path.join(output, 'shared-resources/modinfo.json')));
        const deployed = JSON.parse(fs.readFileSync(path.join(output, 'modinfo.json'), 'utf8'));
        assert.deepStrictEqual(game === 8 ? deployed.Dependencies.Require : deployed.ModDependencies, ['shared-resources', 'existing-mod']);
        assert.strictEqual(deployed.Development, undefined);
        assert.strictEqual(fs.readFileSync(file, 'utf8'), source);
        assert.deepStrictEqual(errors, []);
      });
    }
  }
});
