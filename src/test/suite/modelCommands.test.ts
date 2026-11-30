import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { toolAvailable } from '../../tools/runtime';

const external = path.resolve(__dirname, '../../../external');
const fixture = path.resolve(__dirname, '../../../src/test/suite/data/models/plant-colors.gltf');

suite('model conversion commands', () => {
  (toolAvailable(external, 'rdm') ? test : test.skip)('glTF → RDM → GLB uses the unified tool and preserves existing outputs', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno model commands '));
    try {
      const gltf = path.join(root, 'command model.gltf');
      fs.copyFileSync(fixture, gltf);
      await vscode.commands.executeCommand('anno-modding-tools.convertGltfToRdm', vscode.Uri.file(gltf));
      const rdm = path.join(root, 'command model_lod0.rdm');
      assert.ok(fs.statSync(rdm).size > 0);
      await vscode.commands.executeCommand('anno-modding-tools.convertRdmToGlb', vscode.Uri.file(rdm));
      const glb = path.join(root, 'command model_lod0.glb');
      const original = fs.readFileSync(glb);
      assert.strictEqual(original.toString('ascii', 0, 4), 'glTF');
      await vscode.commands.executeCommand('anno-modding-tools.convertRdmToGlb', vscode.Uri.file(rdm));
      assert.deepStrictEqual(fs.readFileSync(glb), original);
      assert.ok(fs.statSync(path.join(root, 'command model_lod0-1.glb')).size > 0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
