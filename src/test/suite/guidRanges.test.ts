import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import { GuidRangeStore, parseGuidRanges, validateGuidRanges, GUID_RANGE_GAMES, GUID_RANGE_REFRESH_INTERVAL } from '../../data/guidRanges';

suite('community GUID range updates', () => {
  let storage: string;
  const markdown = (name: string) => `| User | Start ID | End ID |
| :--- | ---: | ---: |
| _**range start**_ | 1.337.471.142 | |
| ${name} | 1.500.000.000 | 1.500.000.999 |
| _**range end**_ | | 2.147.483.647 |`;
  const bundled = { ['1800']: parseGuidRanges(markdown('Bundled 1800')), ['117']: parseGuidRanges(markdown('Bundled 117')) };
  const filename = (game: string) => path.join(storage, `guidranges-${game}.json`);
  setup(() => { storage = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-guid-ranges-')); });
  teardown(() => { fs.rmSync(storage, { recursive: true, force: true }); });

  test('validates bundled snapshots and parses dotted IDs and upstream boundary markers', () => {
    for (const suffix of ['', '-117']) {
      const file = path.resolve(__dirname, `../../../generated/guidranges${suffix}.json`);
      const parsed = validateGuidRanges(JSON.parse(fs.readFileSync(file, 'utf8')));
      assert.ok(parsed.ranges.length > 50);
      assert.ok(parsed.ranges.every(range => Number.isInteger(range.start) && range.end >= range.start));
    }
    assert.strictEqual(parseGuidRanges(markdown('Valid')).ranges[0].start, 1500000000);
    assert.strictEqual(parseGuidRanges(markdown('Valid').replace('1.500.000.000', '1500.000.000')).ranges[0].start, 1500000000);
    assert.throws(() => parseGuidRanges('# README with no tables'), /empty/);
    assert.throws(() => parseGuidRanges(markdown('Bad').replace('1.500.000.000', '1500000000garbage')), /Invalid/);
    assert.throws(() => parseGuidRanges(markdown('Bad').replace('1.500.000.999', '1.499.999.999')), /Invalid/);
    assert.throws(() => parseGuidRanges(markdown('Bad').replace('1.500.000.999', '')), /Invalid/);
  });

  test('disabled updates make no requests and corrupt cache falls back to the bundle', async () => {
    fs.writeFileSync(filename('1800'), '{broken');
    fs.writeFileSync(filename('117'), JSON.stringify({ data: { safe: bundled['117'].safe, ranges: [] }, checkedAt: Date.now() }));
    let calls = 0;
    const store = new GuidRangeStore(storage, bundled, async () => { calls++; throw new Error('Must not download'); });
    await store.refresh(() => false);
    assert.strictEqual(calls, 0);
    assert.strictEqual(store.get('1800'), bundled['1800']);
    assert.strictEqual(store.get('117'), bundled['117']);
  });

  test('updates per game immediately and reuses persistent cache across sessions', async () => {
    const calls: string[] = [];
    const download = async (game: '1800' | '117') => {
      calls.push(game);
      return { status: 200, body: markdown(`Updated ${game}`), etag: `"${game}"` };
    };
    const store = new GuidRangeStore(storage, bundled, download);
    assert.strictEqual(store.get('1800').ranges[0].name, 'Bundled 1800');
    await store.refresh(() => true);
    assert.strictEqual(store.get('1800').ranges[0].name, 'Updated 1800');
    assert.strictEqual(store.get('117').ranges[0].name, 'Updated 117');
    await store.refresh(() => true);
    const nextSession = new GuidRangeStore(storage, bundled, download);
    await nextSession.refresh(() => true);
    assert.deepStrictEqual(calls, ['1800', '117']);
    assert.strictEqual(nextSession.get('117').ranges[0].name, 'Updated 117');
    assert.deepStrictEqual(fs.readdirSync(storage).sort(), ['guidranges-117.json', 'guidranges-1800.json']);
  });

  test('conditional requests retain the cached data on 304 and renew freshness', async () => {
    const old = Date.now() - GUID_RANGE_REFRESH_INTERVAL - 1000;
    for (const game of GUID_RANGE_GAMES) {
      fs.writeFileSync(filename(game), JSON.stringify({ data: bundled[game], checkedAt: old, etag: '"previous"' }));
    }
    const store = new GuidRangeStore(storage, bundled, async (_game, etag) => {
      assert.strictEqual(etag, '"previous"');
      return { status: 304, body: '' };
    });
    await store.refresh(() => true);
    assert.deepStrictEqual(store.get('1800'), bundled['1800']);
    assert.ok(JSON.parse(fs.readFileSync(filename('1800'), 'utf8')).checkedAt > old);
  });

  test('failed or empty updates retain last good data and do not retry every request', async () => {
    const old = Date.now() - GUID_RANGE_REFRESH_INTERVAL - 1000;
    const previous = JSON.stringify({ data: bundled['1800'], checkedAt: old });
    fs.writeFileSync(filename('1800'), previous);
    let calls = 0;
    const warnings: string[] = [];
    const store = new GuidRangeStore(storage, bundled, async game => {
      calls++;
      if (game === '1800') { throw new Error('Offline'); }
      return { status: 200, body: '# No ranges' };
    }, message => warnings.push(message));
    await store.refresh(() => true);
    await store.refresh(() => true);
    assert.strictEqual(calls, 2);
    assert.strictEqual(warnings.length, 2);
    assert.deepStrictEqual(store.get('1800'), bundled['1800']);
    assert.strictEqual(store.get('117'), bundled['117']);
    assert.strictEqual(fs.readFileSync(filename('1800'), 'utf8'), previous);
    assert.strictEqual(fs.existsSync(filename('117')), false);
  });

  test('deduplicates in-flight updates and discards downloads when disabled', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let enabled = true, calls = 0;
    const store = new GuidRangeStore(storage, bundled, async () => {
      calls++;
      await gate;
      return { status: 200, body: markdown('Updated') };
    });
    const pending = store.refresh(() => enabled);
    assert.strictEqual(store.refresh(() => enabled), pending);
    assert.strictEqual(store.get('1800'), bundled['1800']);
    enabled = false;
    release();
    await pending;
    assert.strictEqual(calls, 1);
    assert.strictEqual(store.get('1800'), bundled['1800']);
    assert.deepStrictEqual(fs.readdirSync(storage), []);
  });

  test('hover ranges are game-specific and include the safe upper boundary', () => {
    const filename = require.resolve('../../features/guidUtilsProvider');
    const localRequire = createRequire(filename);
    const exports: any = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8') + `
      exports.setRanges = value => { _guidRanges = value; };
      exports.range = resolveGuidRange;
      exports.safe = resolveSafeRange;
    `, { exports, require: (name: string) => name.startsWith('.') || name === 'vscode' ? {} : localRequire(name) });
    exports.setRanges({ get: (game: '1800' | '117') => bundled[game] });
    assert.match(exports.range('1500000000', '1800')[0], /Bundled 1800/);
    assert.match(exports.range('1500000000', '117')[0], /Bundled 117/);
    assert.match(exports.range('1500000000', '117')[0], /117\/guids.md/);
    assert.match(exports.safe('2147483647', '1800')[0], /^Within the modding GUID range; no reservation found\./);
    assert.match(exports.safe('1337471142', '117')[0], /^Within the modding GUID range; no reservation found\./);
    assert.match(exports.safe('1337471141', '117')[0], /not safe/);
  });
});
