import * as assert from 'assert';
import * as childProcess from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

suite('buildmod.js tests', () => {
  test('no annomod.json cases', async () => {
    const script = path.resolve(__dirname, '../../buildmod.js');
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-anno-buildmod-'));
    const run = (...args: string[]) => childProcess.execFileSync('node', [script, ...args], { cwd });
    try {
      assert.doesNotThrow(() => run());
      assert.throws(() => run('notavail'));
      assert.doesNotThrow(() => run('notavail*'));
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
