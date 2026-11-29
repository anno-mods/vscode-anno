import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as xml2js from 'xml2js';
import * as vscode from 'vscode';

import * as fsutils from '../../utils/fsutils';
import { toolAvailable } from '../../tools/runtime';

const external = path.resolve(__dirname, '../../../external');
const sourcePath = path.resolve(__dirname, '../../../src/test/suite/data');

suite('file conversion tests', () => {
  let tempPath: string;
  suiteSetup(() => {
    tempPath = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-anno-tests-'));
  });
  suiteTeardown(() => fs.rmSync(tempPath, { recursive: true, force: true }));

  // Run real converter tests when this platform has the required tools.
  (toolAvailable(external, 'annotex') ? test : test.skip)('PNG to DDS command', async () => {
    const fakePng = path.join(tempPath, 'fake.png');
    fsutils.ensureDir(path.dirname(fakePng));
    fs.copyFileSync(path.join(sourcePath, 'fake.png'), fakePng);
    await vscode.commands.executeCommand('anno-modding-tools.pngToDds', vscode.Uri.file(fakePng));
    assert(fs.existsSync(fakePng));

    assert(fs.existsSync(fsutils.swapExtension(fakePng, '.dds')));
  });

  (toolAvailable(external, 'annotex') && toolAvailable(external, 'texconv') ? test : test.skip)('DDS to PNG command', async () => {
    const fakePng = path.join(tempPath, 'decode.png');
    fs.copyFileSync(path.join(sourcePath, 'fake.png'), fakePng);
    await vscode.commands.executeCommand('anno-modding-tools.pngToDds', vscode.Uri.file(fakePng));
    const fakePng_ = fsutils.swapExtension(fakePng, '_.dds');
    fs.renameSync(fsutils.swapExtension(fakePng, '.dds'), fakePng_);
    await vscode.commands.executeCommand('anno-modding-tools.ddsToPng', vscode.Uri.file(fakePng_));
    assert(fs.existsSync(fsutils.swapExtension(fakePng, '_.png')));
  });

  test('.cfg.yaml commands', async () => {
    const relTestPath = 'reskin';
    const tempTestPath = path.join(tempPath, relTestPath);

    const modifier = 'in-modified.cfg.yaml';

    fsutils.ensureDir(tempTestPath);
    fs.copyFileSync(path.join(sourcePath, relTestPath, modifier), path.join(tempTestPath, modifier));
    fs.copyFileSync(path.join(sourcePath, relTestPath, 'in-config.cfg'), path.join(tempTestPath, 'in-config.cfg'));

    const modifierPath = path.join(tempTestPath, modifier);
    const resultPath = path.join(tempTestPath, path.basename(modifier, '.yaml'));
    await vscode.commands.executeCommand('anno-modding-tools.cfgyamlToCfg', vscode.Uri.file(modifierPath));
    assert(fs.existsSync(resultPath));

    const resultContent = await xml2js.parseStringPromise(fs.readFileSync(resultPath, 'utf8'));
    const expectedContent = await xml2js.parseStringPromise(fs.readFileSync(path.join(sourcePath, relTestPath, 'expected.cfg'), 'utf8'));

    assert.deepStrictEqual(resultContent, expectedContent);
  });

  (toolAvailable(external, 'annomod') ? suite : suite.skip)('.rdp.xml commands', () => {

    test('fetch test XML', async () => {
      const originalRdp = path.join(sourcePath, 'sparks.rdp.xml');
      const convertingRdp = path.join(tempPath, 'sparks.rdp.xml');

      fsutils.ensureDir(path.dirname(convertingRdp));
      fs.copyFileSync(originalRdp, convertingRdp);

      const originalBuffer = fs.readFileSync(originalRdp, 'utf8');

      // cross check
      assert(fs.existsSync(convertingRdp));
      assert.strictEqual(originalBuffer, fs.readFileSync(convertingRdp, 'utf8'));
    });

    test('convert to native RDP, const must differ', async () => {
      const originalRdp = path.join(sourcePath, 'sparks.rdp.xml');
      const convertingRdp = path.join(tempPath, 'sparks.rdp.xml');
      const targetRdp = fsutils.swapExtension(convertingRdp, '.rdp', true);

      const originalBuffer = fs.readFileSync(originalRdp, 'utf8');

      // convert to native RDP, filename doesn't change
      await vscode.commands.executeCommand('anno-modding-tools.xmlToRdp', vscode.Uri.file(convertingRdp));
      assert(fs.existsSync(targetRdp));
      assert.notStrictEqual(originalBuffer, fs.readFileSync(targetRdp));
    });

    test('convert back, content must be equal', async () => {
      const convertingRdp = path.join(tempPath, 'sparks.rdp.xml');
      const targetRdp = fsutils.swapExtension(convertingRdp, '.rdp', true);

      fs.unlinkSync(convertingRdp);
      // convert back, content must be equal
      await vscode.commands.executeCommand('anno-modding-tools.rdpToSimplified', vscode.Uri.file(targetRdp));
      assert(fs.existsSync(convertingRdp));
    });

    test('compare original with roundtrip', async () => {
      const originalRdp = path.join(sourcePath, 'sparks.rdp.xml');
      const convertingRdp = path.join(tempPath, 'sparks.rdp.xml');

      const originalBuffer = fs.readFileSync(originalRdp, 'utf8');

      // parse as json to avoid errors on formatting differences we don't care about (e.g. newlines)
      const resultContent = await xml2js.parseStringPromise(fs.readFileSync(convertingRdp, 'utf8'));
      const expectedContent = await xml2js.parseStringPromise(originalBuffer);

      assert.deepStrictEqual(resultContent, expectedContent);
    });

  });
});
