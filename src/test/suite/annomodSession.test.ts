import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { AnnomodSession, disposeAnnomodSessions, readSessionFile, supportsArchiveBrowsing } from '../../tools/annomodSession';
import { runToolSync, toolAvailable } from '../../tools/runtime';
import { writeRda } from '../rdaFixture';

const external = path.resolve(__dirname, '../../../external');
const available = toolAvailable(external, 'annomod')
  && JSON.parse(runToolSync(external, 'annomod', ['--capabilities'], { encoding: 'utf8' })).serveVersion === 1;
const nativeTest = available ? test : test.skip;
suite('persistent annomod archive client', () => {
  let root: string;
  const sessions: AnnomodSession[] = [];
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno session ')); });
  teardown(() => {
    for (const session of sessions.splice(0)) { session.dispose(); }
    disposeAnnomodSessions(); fs.rmSync(root, { recursive: true, force: true });
  });
  function session(options = {}) {
    const client = new AnnomodSession(external, root, options); sessions.push(client); return client;
  }
  nativeTest('checks directory support without loading a source', async () => {
    const missing = path.join(root, 'does-not-exist');
    assert.strictEqual(await supportsArchiveBrowsing(external, missing), true);
    assert.strictEqual(fs.existsSync(missing), false);
  });
  nativeTest('frames concurrent large binary reads, empty files, and recoverable errors', async () => {
    const bytes = Buffer.alloc(2 * 1024 * 1024 + 19); for (let i = 0; i < bytes.length; i++) { bytes[i] = i % 256; }
    // Dynamic entries avoid special XML/text assumptions in the protocol.
    writeRda(path.join(root, 'data1.rda'), Object.fromEntries([['data/a', bytes], ['data/empty', Buffer.alloc(0)], ['data/模型', Buffer.from('unicode')]]), 7);
    const client = session();
    const [a, missing, empty, unicode] = await Promise.all([client.read('data/a'), client.read('data/missing'), client.read('data/empty'), client.read('data/模型')]);
    assert.deepStrictEqual(a, bytes); assert.strictEqual(missing, undefined);
    assert.deepStrictEqual(empty, Buffer.alloc(0)); assert.strictEqual(unicode!.toString(), 'unicode');
    await assert.rejects(client.read('../outside'), /Invalid game-relative path/);
    assert.deepStrictEqual(await client.read('data/a'), bytes);
  });
  nativeTest('invalidates live archive state when a patch archive appears', async () => {
    writeRda(path.join(root, 'data1.rda'), Object.fromEntries([['data/a', 'old']]));
    assert.strictEqual((await readSessionFile(external, root, 'data/a'))!.toString(), 'old');
    writeRda(path.join(root, 'data2.rda'), Object.fromEntries([['data/a', 'new']]));
    assert.strictEqual((await readSessionFile(external, root, 'data/a'))!.toString(), 'new');
    disposeAnnomodSessions();
    assert.strictEqual((await readSessionFile(external, root, 'data/a'))!.toString(), 'new');
  });
  nativeTest('keeps idle clients resident until explicitly disposed', async () => {
    fs.mkdirSync(path.join(root, 'data')); fs.writeFileSync(path.join(root, 'data/a'), 'a');
    const scheduled: number[] = [], original = global.setTimeout;
    let client: AnnomodSession;
    try {
      // Capture eviction timers without a minute-long test. Only active request
      // deadlines may be scheduled; idle periods must not evict native state.
      global.setTimeout = ((callback: any, delay: number, ...args: any[]) => {
        // The extension host also schedules unrelated background timers while
        // native reads are pending. Capture only timers from the archive client.
        if (/[\\/]annomodSession\.[jt]s:\d+/.test(new Error().stack ?? '')) { scheduled.push(delay); }
        return original(callback, delay, ...args);
      }) as typeof setTimeout;
      client = session();
      assert.strictEqual((await client.read('data/a'))!.toString(), 'a');
    } finally { global.setTimeout = original; }
    assert.ok(scheduled.length > 0);
    assert.ok(scheduled.every(delay => delay === 120000), `Unexpected idle timer: ${scheduled}`);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.strictEqual(client!.closed, false);
    assert.strictEqual((await client!.read('data/a'))!.toString(), 'a');
    client!.dispose();
    assert.strictEqual(client!.closed, true);
    await assert.rejects(client!.read('data/a'), /closed/);
    assert.strictEqual((await readSessionFile(external, root, 'data/a'))!.toString(), 'a');
  });
  nativeTest('keeps older bundles working through one-shot reads', async () => {
    if (process.platform === 'win32') { return; }
    const tools = path.join(root, 'tools'); fs.mkdirSync(tools);
    const binary = path.join(external, 'bin', `${process.platform}-${process.arch}`, 'annomod').replace(/'/g, "'\\''");
    fs.writeFileSync(path.join(tools, 'annomod'), `#!/bin/sh
if [ "$1" = "--capabilities" ]; then echo '{"tool":"annomod"}'; exit 0; fi
if [ "$1" = "serve" ]; then exit 99; fi
exec '${binary}' "$@"
`, { mode: 0o755 });
    assert.strictEqual(await supportsArchiveBrowsing(tools, root), false);
    fs.mkdirSync(path.join(root, 'data')); fs.writeFileSync(path.join(root, 'data/a'), 'legacy');
    assert.strictEqual((await readSessionFile(tools, root, 'data/a'))!.toString(), 'legacy');
    assert.strictEqual(await readSessionFile(tools, root, 'data/missing'), undefined);
  });
  nativeTest('replaces a resident process when its tool binary changes', async () => {
    if (process.platform === 'win32') { return; }
    const tools = path.join(root, 'tools'); fs.mkdirSync(tools);
    const binary = path.join(external, 'bin', `${process.platform}-${process.arch}`, 'annomod').replace(/'/g, "'\\''");
    const log = path.join(root, 'sessions').replace(/'/g, "'\\''"), wrapper = path.join(tools, 'annomod');
    const script = `#!/bin/sh
if [ "$1" = "serve" ]; then echo $$ >> '${log}'; fi
exec '${binary}' "$@"
`;
    fs.writeFileSync(wrapper, script, { mode: 0o755 });
    fs.mkdirSync(path.join(root, 'data')); fs.writeFileSync(path.join(root, 'data/a'), 'a');
    await readSessionFile(tools, root, 'data/a');
    await readSessionFile(tools, root, 'data/a');
    assert.strictEqual(fs.readFileSync(path.join(root, 'sessions'), 'utf8').trim().split(/\r?\n/).length, 1);
    fs.writeFileSync(wrapper, script + '\n# updated binary\n', { mode: 0o755 });
    assert.strictEqual((await readSessionFile(tools, root, 'data/a'))!.toString(), 'a');
    const pids = fs.readFileSync(path.join(root, 'sessions'), 'utf8').trim().split(/\r?\n/).map(Number);
    assert.strictEqual(pids.length, 2); assert.notStrictEqual(pids[0], pids[1]);
    for (let i = 0; i < 50; i++) {
      try { process.kill(pids[0], 0); } catch { return; }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Previous native process was not stopped');
  });
  test('rejects malformed response frames', async () => {
    if (process.platform === 'win32') { return; }
    // Keep stdin open until the client rejects the frame, avoiding an unrelated EPIPE race.
    fs.writeFileSync(path.join(root, 'annomod'), "#!/bin/sh\ndd bs=1 count=4 >/dev/null 2>&1\nprintf '\\377\\377\\377\\377'\nexec cat >/dev/null\n", { mode: 0o755 });
    const client = new AnnomodSession(root, root); sessions.push(client);
    await assert.rejects(client.read('data/a'), /Invalid annomod session response: Invalid header length/); assert.ok(client.closed);
  });
  test('rejects all queued requests if the native process cannot be started', async () => {
    // A real executable which rejects serve exercises process exit and recovery.
    const binary = path.join(root, process.platform === 'win32' ? 'annomod.exe' : 'annomod');
    if (process.platform === 'win32') { return; }
    fs.writeFileSync(binary, '#!/bin/sh\necho session-failure >&2\nexit 1\n', { mode: 0o755 });
    const client = new AnnomodSession(root, root); sessions.push(client);
    const results = await Promise.allSettled([client.read('data/a'), client.read('data/b')]);
    assert.ok(results.every(result => result.status === 'rejected')); assert.ok(client.closed);
  });
  test('times out a hung process and rejects queued requests', async () => {
    if (process.platform === 'win32') { return; }
    fs.writeFileSync(path.join(root, 'annomod'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    const client = new AnnomodSession(root, root, { timeoutMs: 30 }); sessions.push(client);
    await assert.rejects(client.read('data/a'), /timed out/); assert.ok(client.closed);
  });
});
