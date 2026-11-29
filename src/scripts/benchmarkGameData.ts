/** Reproduce: node out/scripts/benchmarkGameData.js <game-path> <117|1800> [runs=3] */
import * as assert from 'assert';
import * as child from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { performance } from 'perf_hooks';
import { runGameDataJob } from '../data/gameDataWorkerClient';
import { prepareVanillaAssets } from '../data/vanillaTemplateBaseline';
import { serializeMetadata } from '../data/assetMetadataModel';
import type { AssetMetadata } from '../data/assetMetadataModel';
import type { IAsset } from '../anno/xml';

const gamePath = path.resolve(process.argv[2]);
const version = process.argv[3] === '117' ? 8 : 7;
const mode = process.argv[4];
const external = path.resolve(__dirname, '../../external');
const base = version === 8 ? 'data/base/config/export' : 'data/config/export/main/asset';
const relative = { templates: base + '/templates.xml', properties: base + (version === 8 ? '/properties-meta.xml' : '/properties-toolone.xml'),
  defaults: base + '/properties.xml', datasets: version === 8 ? 'data/base/config/game/datasets.xml' : base + '/datasets.xml' };

async function measure() {
  const storage = process.argv[5], started = performance.now();
  let assets: IAsset[], metadata: AssetMetadata;
  if (mode === 'native') {
    const result = await runGameDataJob<{ assets: IAsset[]; metadata: AssetMetadata }>({ type: 'database', version, gamePath,
      storage, external, revision: 'benchmark', extracted: false });
    if (!result) { throw new Error('Build xmltest with native game-data support first.'); }
    ({ assets, metadata } = result);
  } else {
    // Preserve the historical separate JS/RdaConsole baseline by hiding xmltest.
    const legacyExternal = path.join(storage, 'legacy-tools');
    fs.mkdirSync(legacyExternal, { recursive: true });
    for (const name of ['managed', 'build', 'RdaConsole']) {
      const source = path.join(external, name), target = path.join(legacyExternal, name);
      if (fs.existsSync(source) && !fs.existsSync(target)) { fs.symlinkSync(source, target, 'junction'); }
    }
    const file = (relative: string) => runGameDataJob<string>({ type: 'file', relative, version, gamePath, storage, external: legacyExternal, extracted: false });
    [assets, metadata] = await Promise.all([
      file(base + '/assets.xml').then(filename => runGameDataJob<{ assets: IAsset[] }>({ type: 'symbols', filename, revision: 'benchmark', cacheFile: path.join(storage, 'symbols.json') })).then(result => result.assets),
      (async () => {
        const cacheFile = path.join(storage, 'metadata.json');
        try { return await runGameDataJob<AssetMetadata>({ type: 'metadata', signature: 'benchmark', cacheFile }); } catch {}
        const files = Object.fromEntries(await Promise.all(Object.entries(relative).map(async ([key, relative]) => [key, await file(relative)]))) as typeof relative;
        return runGameDataJob<AssetMetadata>({ type: 'metadata', signature: 'benchmark', cacheFile, files });
      })()
    ]);
  }
  if (mode === 'javascript') { prepareVanillaAssets(assets); }
  const durationMs = performance.now() - started;
  fs.writeFileSync(path.join(storage, 'result.json'), JSON.stringify({ assets, metadata: serializeMetadata(metadata) }));
  console.log(JSON.stringify({ mode, durationMs, assets: assets.length, templates: metadata.templates.size, properties: metadata.properties.size }));
}

async function main() {
  if (mode === 'native' || mode === 'javascript') { await measure(); return; }
  const runs = Number(mode || 3), root = fs.mkdtempSync(path.join(os.tmpdir(), `anno-benchmark-${version}-`));
  if (!Number.isInteger(runs) || runs < 1) { throw new Error('runs must be a positive integer'); }
  const timings: Record<string, number[]> = {};
  let counts = {};
  for (let run = 0; run < runs; run++) {
    const folders: Record<string, string> = {};
    for (const backend of run % 2 ? ['native', 'javascript'] : ['javascript', 'native']) {
      const storage = path.join(root, `${run}-${backend}`); folders[backend] = storage; fs.mkdirSync(storage);
      for (const state of ['rebuild', 'cached']) {
        const result = child.spawnSync(process.execPath, [__filename, gamePath, process.argv[3], backend, storage],
          { encoding: 'utf8', timeout: 180000, maxBuffer: 10 * 1024 * 1024 });
        if (result.status !== 0) { throw new Error(result.stderr || result.stdout || String(result.error)); }
        const timing = JSON.parse(result.stdout.trim().split('\n').pop()!);
        const key = `${backend}-${state}`; (timings[key] ??= []).push(timing.durationMs);
        console.log(`${run + 1}/${runs} ${key}: ${timing.durationMs.toFixed(1)} ms`);
      }
    }
    const native = JSON.parse(fs.readFileSync(path.join(folders.native, 'result.json'), 'utf8'));
    assert.deepStrictEqual(native, JSON.parse(fs.readFileSync(path.join(folders.javascript, 'result.json'), 'utf8')));
    counts = { assets: native.assets.length, templates: native.metadata.templates.length, properties: native.metadata.properties.length, datasets: native.metadata.datasets.length };
    for (const folder of Object.values(folders)) { fs.rmSync(folder, { recursive: true, force: true }); }
    console.log('Full symbols and metadata parity verified.');
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const report = { game: process.argv[3], gamePath, runs, node: process.version, platform: `${process.platform}-${process.arch}`,
    cpu: os.cpus()[0]?.model, counts,
    note: 'Rebuild uses fresh app caches; OS file caches are not flushed. Cached runs restart workers/processes.',
    timings, mediansMs: Object.fromEntries(Object.entries(timings).map(([key, times]) => [key, median(times)])), parity: true };
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, undefined, 2));
  console.log(JSON.stringify(report, undefined, 2));
  console.log(`Report: ${root}/report.json`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
