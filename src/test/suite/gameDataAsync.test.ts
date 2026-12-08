/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runGameDataJob } from '../../data/gameDataWorkerClient';
import { writeGameData } from '../rdaFixture';
import { runTool } from '../../tools/runtime';
import type { IAsset } from '../../anno/xml';

suite('background game data work', () => {
  test('invalid settings fail before native tools start and recover after correcting the source', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-invalid-source-'));
    try {
      const job = { type: 'file' as const, version: 7, gamePath: '[{"message":"pasted diagnostics"}]'.repeat(100),
        relative: 'data/file', storage: path.join(root, 'cache'), external: path.join(root, 'no-tools'), extracted: false };
      await assert.rejects(runGameDataJob(job), (error: Error) => {
        assert.ok(error.message.includes('anno.1800.gamePath'));
        assert.ok(error.message.includes('Select your game installation'));
        assert.ok(!error.message.includes('pasted diagnostics'));
        assert.ok(!error.message.includes('annomod is not installed'));
        assert.ok(error.message.length < 250);
        return true;
      });
      assert.strictEqual(fs.existsSync(job.storage), false);
      const source = path.join(root, 'source');
      await assert.rejects(runGameDataJob({ ...job, gamePath: source }), /anno\.1800\.gamePath/);
      fs.mkdirSync(path.join(source, 'data'), { recursive: true });
      fs.writeFileSync(path.join(source, job.relative), 'recovered');
      const bytes = await runGameDataJob<Uint8Array>({ ...job, gamePath: source, extracted: true,
        external: path.resolve(__dirname, '../../../external') });
      assert.strictEqual(Buffer.from(bytes).toString(), 'recovered');
      await assert.rejects(runGameDataJob({ ...job, gamePath: source, relative: 'data/missing', extracted: true,
        external: path.resolve(__dirname, '../../../external') }), (error: Error) => {
        assert.ok(!error.message.includes('\n'), 'worker stacks must not become user-facing messages');
        assert.ok(error.stack?.includes('\n'), 'keep the original worker stack available for debugging');
        return true;
      });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  test('cold indexing yields to editor callbacks and identical callers share one worker job', async function () {
    this.timeout(10000);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-background-'));
    try {
      writeGameData(root, 8, '<Assets>' + Array.from({ length: 20000 }, (_, i) => `<Asset><Template>Product</Template><Values><Standard><GUID>${i + 1}</GUID><Name>P${i}</Name></Standard><Product/></Values></Asset>`).join('') + '</Assets>');
      const job = { type: 'database' as const, version: 8, gamePath: root, storage: path.join(root, 'cache'), external: path.resolve(__dirname, '../../../external'), revision: 'test', extracted: true };
      let ticks = 0;
      const timer = setInterval(() => ticks++, 5);
      let cold: { assets: IAsset[]; cacheHit: boolean };
      try {
        const first = runGameDataJob<typeof cold>(job), shared = runGameDataJob<typeof cold>(job);
        assert.strictEqual(first, shared);
        cold = await first;
      } finally { clearInterval(timer); }
      assert.ok(ticks > 2, 'the extension-host event loop must run while XML is indexed');
      assert.strictEqual(cold.assets.length, 20000);
      assert.strictEqual(cold.cacheHit, false);
      assert.strictEqual(cold.assets[0].properties, cold.assets[1].properties, 'worker transfer preserves interned property lists');
      const warm = await runGameDataJob<typeof cold>(job);
      assert.strictEqual(warm.cacheHit, true);
      assert.strictEqual(warm.assets.length, cold.assets.length);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  test('native evaluation yields while its child process runs and forwards stdin', async function () {
    if (process.platform === 'win32') { this.skip(); }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-native-async-'));
    try {
      const executable = path.join(root, 'annomod');
      fs.writeFileSync(executable, '#!/bin/sh\nsleep 0.1\ncat\n', { mode: 0o755 });
      let ticks = 0; const timer = setInterval(() => ticks++, 5);
      try { assert.strictEqual(await runTool(root, 'annomod', [], { input: 'patch-input', timeout: 1000 }), 'patch-input'); }
      finally { clearInterval(timer); }
      assert.ok(ticks > 2);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
