import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTool } from '../../tools/runtime';
import { TestCancellationTokenSource } from '../cancellation';

suite('native process limits', () => {
  let root: string;
  setup(function () {
    if (process.platform === 'win32') { this.skip(); }
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-process-'));
  });
  teardown(() => { if (root) { fs.rmSync(root, { recursive: true, force: true }); } });
  function executable(body: string) {
    fs.writeFileSync(path.join(root, 'annomod'), '#!/bin/sh\n' + body, { mode: 0o755 });
  }

  test('forwards stdout and stderr on native failures so diagnostics are retained', async () => {
    executable('echo patch-warning\necho native-error >&2\nexit 1\n');
    await assert.rejects(runTool(root, 'annomod', []), (error: any) =>
      error.stdout.includes('patch-warning') && error.stderr.includes('native-error'));
  });

  test('kills timed-out native work while the event loop remains responsive', async () => {
    executable('exec sleep 10\n');
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5), started = Date.now();
    try { await assert.rejects(runTool(root, 'annomod', [], { timeout: 80, killSignal: 'SIGKILL' }), (error: any) => error.killed); }
    finally { clearInterval(timer); }
    assert.ok(ticks > 0);
    assert.ok(Date.now() - started < 3000, 'timeout must stop the process promptly');
  });

  test('cancels a running child and skips work that was already cancelled', async () => {
    executable('exec sleep 10\n');
    const source = new TestCancellationTokenSource();
    const work = runTool(root, 'annomod', [], {}, source.token);
    source.cancel();
    await assert.rejects(work);
    executable('touch "' + path.join(root, 'spawned') + '"\n');
    await assert.rejects(runTool(root, 'annomod', [], {}, source.token));
    assert.ok(!fs.existsSync(path.join(root, 'spawned')));
  });
});
