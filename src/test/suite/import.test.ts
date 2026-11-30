import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as xml2js from 'xml2js';

import { PropImporter } from '../../features/commands/propImporter';
import { InfoImporter } from '../../features/commands/infoImporter';
import { FcImporter } from '../../features/commands/fcImporter';
import * as fsutils from '../../utils/fsutils';

const sourcePath = path.resolve(__dirname, '../../../src/test/suite/data');

suite('import tests', () => {
  let tempPath: string;
  suiteSetup(() => {
    tempPath = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-anno-tests-'));
  });
  suiteTeardown(() => fs.rmSync(tempPath, { recursive: true, force: true }));

  test('simple prop import', async () => {
    const propsGltf = path.join(sourcePath, 'props.gltf');
    const simpleCfg = path.join(tempPath, 'simple.cfg');
    fsutils.ensureDir(path.dirname(simpleCfg));
    fs.copyFileSync(path.join(sourcePath, 'simple.cfg'), simpleCfg);

    PropImporter.commandImportProps(simpleCfg, propsGltf);

    const imported = await xml2js.parseStringPromise(fs.readFileSync(simpleCfg, 'utf8'));
    const expected = await xml2js.parseStringPromise(fs.readFileSync(path.join(sourcePath, 'simple-expected.cfg'), 'utf8'));

    assert.deepStrictEqual(imported, expected);
  });

  test('IFO import', async () => {
    const propsGltf = path.join(sourcePath, 'props.gltf');
    const ifo = path.join(tempPath, 'hitbox.ifo');
    fsutils.ensureDir(path.dirname(ifo));
    fs.copyFileSync(path.join(sourcePath, 'hitbox.ifo'), ifo);

    InfoImporter.commandImportInfo(ifo, propsGltf);

    const imported = await xml2js.parseStringPromise(fs.readFileSync(ifo, 'utf8'));
    const expected = await xml2js.parseStringPromise(fs.readFileSync(path.join(sourcePath, 'hitbox-expected.ifo'), 'utf8'));

    assert.deepStrictEqual(imported, expected);
  });

  test('empty IFO import', async () => {
    const propsGltf = path.join(sourcePath, 'empty.gltf');
    const ifo = path.join(tempPath, 'empty.ifo');
    fsutils.ensureDir(path.dirname(ifo));
    fs.copyFileSync(path.join(sourcePath, 'hitbox.ifo'), ifo);

    InfoImporter.commandImportInfo(ifo, propsGltf);

    const imported = await xml2js.parseStringPromise(fs.readFileSync(ifo, 'utf8'));
    const expected = await xml2js.parseStringPromise(fs.readFileSync(path.join(sourcePath, 'hitbox.ifo'), 'utf8'));

    assert.deepStrictEqual(imported, expected);
  });

  test('fc feedback import', async () => {
    const fcGltf = path.join(sourcePath, 'fc.gltf');
    const fc = path.join(tempPath, 'fc.cf7');
    fsutils.ensureDir(path.dirname(fc));
    fs.copyFileSync(path.join(sourcePath, 'fc.cf7'), fc);

    FcImporter.commandImportFeedback(fc, fcGltf);

    const imported = await xml2js.parseStringPromise(fs.readFileSync(fc, 'utf8'));
    const expected = await xml2js.parseStringPromise(fs.readFileSync(path.join(sourcePath, 'fc-expected.cf7'), 'utf8'));

    assert.deepStrictEqual(imported, expected);
  });
});
