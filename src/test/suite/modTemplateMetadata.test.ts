/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { createRequire } from 'module';
import * as xmldoc from 'xmldoc';
import { effectiveTemplateMetadata } from '../../data/modTemplateMetadata';
import { toolAvailable } from '../../tools/runtime';
import { nativeGameDataAvailable } from '../../tools/nativeGameData';
import { writeRda } from '../rdaFixture';
import type { AssetMetadata } from '../../data/assetMetadataModel';

suite('effective mod template snapshots', async () => {
  let root: string;
  setup(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'anno-templates-')); });
  teardown(() => fs.rmSync(root, { recursive: true, force: true }));
  const external = path.resolve(__dirname, '../../../external');
  const base = (): AssetMetadata => ({ templates: new Map([['Product', { name: 'Product', properties: ['Standard', 'Product'] }]]), properties: new Map(), datasets: new Map() });
  function options(game: number) {
    const modRoot = path.join(root, 'mod'); fs.mkdirSync(modRoot);
    fs.writeFileSync(path.join(modRoot, 'modinfo.json'), JSON.stringify({ ModID: 'templates-test', Anno: game, Version: '1.0.0' }));
    const original = path.join(root, 'original.xml');
    fs.writeFileSync(original, '<Templates><Template><Name>Product</Name><Properties><Standard/><Product/></Properties></Template></Templates>');
    const relativePath = game === 5 ? 'data/config/game/templates.xml' : game === 8 ? 'data/base/config/export/templates.xml' : 'data/config/export/main/asset/templates.xml';
    const filename = path.join(modRoot, relativePath); fs.mkdirSync(path.dirname(filename), { recursive: true });
    return { modRoot, dependencies: [] as string[], version: game, relativePath, original: () => original,
      external, storage: path.join(root, 'cache'), documents: [] as { fileName: string; version: number; isDirty: boolean; getText(): string }[], filename };
  }
  for (const game of [5, 7, 8]) {
    (nativeGameDataAvailable(external, game) ? test : test.skip)(`game ${game} evaluates archive-backed templates and detects archive updates`, async () => {
      const config = options(game), metadata = base();
      const source = path.join(root, 'game.rda');
      const template = fs.readFileSync(config.original(), 'utf8');
      writeRda(source, { [config.relativePath]: template }, 7);
      fs.writeFileSync(config.filename, '<ModOps><ModOp Type="add" Path="/Templates"><Template><Name>Custom</Name><Properties><Standard/></Properties></Template></ModOp></ModOps>');
      const archived = { ...config, original: () => ({ source, path: config.relativePath }) };
      const first = await effectiveTemplateMetadata(metadata, archived);
      assert.ok(first.templates.has('Custom'));
      assert.strictEqual(await effectiveTemplateMetadata(metadata, archived), first);
      writeRda(source, { [config.relativePath]: template.replace('<Product/>', '<Product/><NewBaseProperty/>') }, 7);
      const changed = await effectiveTemplateMetadata(metadata, archived);
      assert.ok(changed.templates.get('Product')?.properties.includes('NewBaseProperty'));
      assert.ok(!fs.existsSync(path.join(config.storage, 'game-files')));
    });

    (toolAvailable(external, 'annomod') ? test : test.skip)(`game ${game} applies actual include/condition/removal semantics and caches per-mod results`, async () => {
      const config = options(game), metadata = base();
      fs.writeFileSync(path.join(path.dirname(config.filename), 'template.include.xml'), '<ModOps><ModOp Type="add" Path="/Templates"><Template><Name>CustomProduct</Name><Properties><Standard/><Product/></Properties></Template></ModOp></ModOps>');
      fs.writeFileSync(config.filename, '<ModOps><Include File="template.include.xml"/><ModOp Type="add" Path="/Templates" Condition="/Missing"><Template><Name>NeverCreated</Name><Properties/></Template></ModOp></ModOps>');
      const result = (await effectiveTemplateMetadata(metadata, config));
      assert.ok(!result.templatesUncertain);
      assert.strictEqual(result.templates.get('CustomProduct')?.modded, true);
      assert.ok(!result.templates.has('NeverCreated'));
      assert.strictEqual((await effectiveTemplateMetadata(metadata, config)), result);
      fs.writeFileSync(config.filename, '<ModOps><ModOp Type="remove" Path="/Templates/Template[Name=\'Product\']"/></ModOps>');
      const removed = (await effectiveTemplateMetadata(metadata, config));
      // Empty template documents are intentionally uncertain, never a fabricated registry.
      assert.ok(removed.templatesUncertain || !removed.templates.has('Product'));
    });
  }
  test('unavailable tools and dirty dependency includes produce conservative uncertainty without leaking definitions', async () => {
    const config = options(8), metadata = base();
    fs.writeFileSync(config.filename, '<ModOps><Include File="missing.include.xml"/></ModOps>');
    const result = (await effectiveTemplateMetadata(metadata, config));
    assert.ok(result.templatesUncertain);
    assert.strictEqual(result.templates, metadata.templates);
    assert.strictEqual((await effectiveTemplateMetadata(metadata, config)), result);
  });
  for (const game of [5, 7, 8]) {
    (toolAvailable(external, 'annomod') ? test : test.skip)(`game ${game} defers missing include handling to the native loader`, async () => {
      const config = options(game), metadata = base();
      fs.writeFileSync(config.filename, '<ModOps><Include File="missing.include.xml" Condition="/Missing"/></ModOps>');
      // Both bundled loaders resolve Includes before evaluating their Condition.
      assert.ok((await effectiveTemplateMetadata(metadata, config)).templatesUncertain);
      fs.writeFileSync(config.filename, '<ModOps><Include File="missing.include.xml"/></ModOps>');
      assert.ok((await effectiveTemplateMetadata(metadata, config)).templatesUncertain);
    });
  }

  function mockSession() {
    const filename = require.resolve('../../data/modTemplateMetadata'), localRequire = createRequire(filename), exports: any = {};
    const counters = { reads: 0, parses: 0, native: 0, originals: 0 };
    let now = 100000, fail = false;
    const filesystem = { ...fs, readFileSync(file: any, ...args: any[]) {
      if (String(file).endsWith('.xml')) { counters.reads++; }
      return (fs.readFileSync as any)(file, ...args);
    } };
    const mocks = {
      fs: filesystem,
      xmldoc: { XmlDocument: class { constructor(text: string) { counters.parses++; return new xmldoc.XmlDocument(text); } } },
      '../tools/runtime': { async runTool(_external: string, _tool: string, args: string[], _options: any) {
        counters.native++;
        assert.strictEqual(_options.timeout, 10000, 'native patch evaluation must be bounded');
        assert.strictEqual(_options.includeStderr, true, 'successful commands can report template errors on stderr');
        if (fail) { throw new Error('tool unavailable'); }
        fs.writeFileSync(args[args.indexOf('-o') + 1], '<Templates><Template><Name>Product</Name><Properties><Standard/><Product/></Properties></Template><Template><Name>Custom</Name><Properties><Product/></Properties></Template></Templates>');
        return '';
      } }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { exports, process, Date: class extends Date { static now() { return now; } },
      require: (name: string) => name in mocks ? mocks[name as keyof typeof mocks] : localRequire(name) });
    return { counters, load: exports.effectiveTemplateMetadata as typeof effectiveTemplateMetadata,
      advance() { now += 6000; }, setFailure(value: boolean) { fail = value; } };
  }

  test('checks persisted stat manifests before XML reads, original lookup, native execution or parsing on fresh sessions', async () => {
    const config = options(8), metadata = base(), first = mockSession();
    const include = path.join(path.dirname(config.filename), 'child.include.xml');
    fs.writeFileSync(config.filename, '<ModOps><Include File="child.include.xml"/></ModOps>');
    fs.writeFileSync(include, '<ModOps/>');
    let originals = 0;
    const cached = { ...config, sourceSignature: 'game-revision-1', original: () => { originals++; return config.original(); } };
    const result = (await first.load(metadata, cached));
    assert.ok(result.templates.has('Custom'));
    const before = { ...first.counters };
    assert.strictEqual((await first.load(metadata, cached)), result);
    assert.deepStrictEqual(first.counters, before);
    const restarted = mockSession();
    const restored = (await restarted.load(base(), cached));
    assert.ok(restored.templates.has('Custom'));
    assert.strictEqual(restarted.counters.reads, 0);
    assert.strictEqual(restarted.counters.parses, 0);
    assert.strictEqual(restarted.counters.native, 0);
    assert.strictEqual(originals, 1);
    const cacheFiles = fs.readdirSync(path.join(config.storage, 'template-views'));
    const serialized = fs.readFileSync(path.join(config.storage, 'template-views', cacheFiles[0]), 'utf8');
    assert.ok(!serialized.includes('<ModOps>'), 'persist normalized metadata and filenames, not full XML');
  });

  test('invalidates for includes, newly present dependency patches, modinfo options and base-game revisions', async () => {
    const config = options(8), metadata = base(), session = mockSession();
    const include = path.join(path.dirname(config.filename), 'child.include.xml');
    fs.writeFileSync(config.filename, '<ModOps><Include File="child.include.xml" Condition="/Missing"/></ModOps>');
    const dependency = path.join(root, 'dep'); fs.mkdirSync(dependency);
    const cached = { ...config, dependencies: [dependency], sourceSignature: 'game-1' };
    assert.ok(!(await session.load(metadata, cached)).templatesUncertain, 'a missing include alone must not override a successful native result'); assert.strictEqual(session.counters.native, 1);
    fs.writeFileSync(include, '<ModOps/>'); (await session.load(metadata, cached)); assert.strictEqual(session.counters.native, 2);
    fs.writeFileSync(include, '<ModOps><!-- changed --></ModOps>'); (await session.load(metadata, cached)); assert.strictEqual(session.counters.native, 3);
    const main = path.join(dependency, config.relativePath); fs.mkdirSync(path.dirname(main), { recursive: true });
    fs.writeFileSync(main, '<ModOps/>'); (await session.load(metadata, cached)); assert.strictEqual(session.counters.native, 4);
    const modinfo = path.join(config.modRoot, 'modinfo.json');
    const modified = fs.statSync(modinfo).mtimeMs;
    fs.writeFileSync(modinfo, '{"ModID":"templates-test","Options":{"Enabled":true}}');
    // Equal-size writes can share a timestamp on Windows; model a later save explicitly.
    fs.utimesSync(modinfo, new Date(modified + 2000), new Date(modified + 2000));
    (await session.load(metadata, cached)); assert.strictEqual(session.counters.native, 5);
    (await session.load(metadata, { ...cached, sourceSignature: 'game-2' })); assert.strictEqual(session.counters.native, 6);
    fs.unlinkSync(main); fs.unlinkSync(config.filename);
    assert.strictEqual((await session.load(metadata, cached)), metadata, 'removed patches restore the base view');
  });

  test('retains unsupported dirty states as uncertain and recovers after save or revert', async () => {
    const config = options(8), metadata = base(), session = mockSession();
    const include = path.join(path.dirname(config.filename), 'child.include.xml');
    fs.writeFileSync(config.filename, '<ModOps><Include File="child.include.xml"/></ModOps>'); fs.writeFileSync(include, '<ModOps/>');
    const cached = { ...config, sourceSignature: 'game-1' };
    (await session.load(metadata, cached));
    let texts = 0;
    const document = { fileName: include, version: 1, isDirty: true, getText() { texts++; return '<ModOps><!-- dirty --></ModOps>'; } };
    const dirty = { ...cached, documents: [document] };
    const view = (await session.load(metadata, dirty));
    assert.ok(!view.templatesUncertain, 'one own include is passed through native stdin');
    const reads = texts; assert.strictEqual((await session.load(metadata, dirty)), view); assert.strictEqual(texts, reads);
    const modinfo = { fileName: path.join(config.modRoot, 'modinfo.json'), version: 1, isDirty: true, getText: () => '{"Options":{"Enabled":false}}' };
    assert.ok((await session.load(metadata, { ...cached, documents: [modinfo] })).templatesUncertain, 'unsaved JSON options cannot be applied by XML stdin');
    modinfo.isDirty = false;
    assert.ok(!(await session.load(metadata, { ...cached, documents: [modinfo] })).templatesUncertain, 'reverting options restores a complete view');
    const main = { ...document, fileName: config.filename, getText: () => '<ModOps><Include File="child.include.xml"/></ModOps>' };
    assert.ok((await session.load(metadata, { ...cached, documents: [main, document] })).templatesUncertain);
    assert.ok((await session.load(metadata, { ...cached, dependenciesUncertain: true })).templatesUncertain);
  });

  test('does not persist native failures and retries after backoff or on a fresh session', async () => {
    const config = options(8), metadata = base(), session = mockSession(); fs.writeFileSync(config.filename, '<ModOps/>');
    const cached = { ...config, sourceSignature: 'game-1' }; session.setFailure(true);
    const failed = (await session.load(metadata, cached)); assert.ok(failed.templatesUncertain);
    session.setFailure(false); assert.strictEqual((await session.load(metadata, cached)), failed); assert.strictEqual(session.counters.native, 1);
    session.advance(); assert.ok(!(await session.load(metadata, cached)).templatesUncertain); assert.strictEqual(session.counters.native, 2);
    const fresh = mockSession(); assert.ok(!(await fresh.load(base(), cached)).templatesUncertain); assert.strictEqual(fresh.counters.native, 0);
  });

  test('missing required dependencies remain uncertain even when no templates patch is present', async () => {
    const config = options(8), metadata = base(), session = mockSession();
    const view = (await session.load(metadata, { ...config, sourceSignature: 'game-1', dependenciesUncertain: true }));
    assert.ok(view.templatesUncertain); assert.strictEqual(session.counters.native, 0);
  });

});
