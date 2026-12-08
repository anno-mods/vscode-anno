/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import * as yaml from 'js-yaml';

const workflow: any = yaml.load(fs.readFileSync(path.resolve(__dirname, '../../../.github/workflows/main.yml'), 'utf8'));

suite('Marketplace release policy', () => {
  const channelFor = (event: string, ref: string, channel?: string) => vm.runInNewContext(
    workflow.jobs.metadata.outputs.channel.slice(3, -2), {
      github: { event_name: event, ref }, inputs: { channel },
      startsWith: (value: string, prefix: string) => value.startsWith(prefix)
    });

  test('tag packages remain stable when their draft GitHub release is published', () => {
    const tag = 'refs/tags/v2.7.0';
    const channel = channelFor('push', tag);
    assert.strictEqual(channel, 'release');
    assert.strictEqual(channelFor('release', tag), channel);
    const draft = workflow.jobs['draft-release'].steps.find((step: any) => step.uses === 'softprops/action-gh-release@v2');
    assert.strictEqual(draft.with.draft, true);
    const prerelease = (channel: string) => vm.runInNewContext(draft.with.prerelease.slice(3, -2), {
      needs: { metadata: { outputs: { channel } } }
    });
    assert.strictEqual(prerelease(channel), false);
    assert.strictEqual(prerelease('prerelease'), true);
  });

  test('manual builds retain their explicit channel and branch builds default to prerelease', () => {
    for (const channel of ['release', 'prerelease']) {
      assert.strictEqual(channelFor('workflow_dispatch', 'refs/tags/v2.7.0', channel), channel);
    }
    assert.strictEqual(channelFor('push', 'refs/heads/main'), 'prerelease');
    assert.strictEqual(channelFor('pull_request', 'refs/pull/1/merge'), 'prerelease');
  });

  const cases = [
    { name: 'publishing or promoting a full release', event: 'release', action: 'released', publish: true },
    { name: 'a release event still marked as draft', event: 'release', action: 'released', draft: true },
    { name: 'a release event still marked as prerelease', event: 'release', action: 'released', prerelease: true },
    { name: 'saving a draft', event: 'release', action: 'created', draft: true },
    { name: 'publishing a prerelease', event: 'release', action: 'prereleased', prerelease: true },
    { name: 'publishing a draft as a prerelease', event: 'release', action: 'published', prerelease: true },
    { name: 'editing release notes', event: 'release', action: 'edited' },
    { name: 'pushing a tag', event: 'push' },
    { name: 'pushing a branch', event: 'push', ref: 'refs/heads/main' },
    { name: 'an ordinary manual build', event: 'workflow_dispatch' },
    { name: 'an explicit manual prerelease', event: 'workflow_dispatch', manual: true, publish: true },
    { name: 'a manual publish on a branch', event: 'workflow_dispatch', manual: true, ref: 'refs/heads/main' }
  ];
  for (const scenario of cases) {
    test(`${scenario.name} ${scenario.publish ? 'publishes' : 'does not publish'}`, () => {
      const triggered = !!workflow.on[scenario.event]
        && (scenario.event !== 'release' || workflow.on.release.types.includes(scenario.action));
      const context = {
        github: { event_name: scenario.event, ref: scenario.ref ?? 'refs/tags/v2.5.0',
          event: { action: scenario.action, release: { draft: scenario.draft ?? false, prerelease: scenario.prerelease ?? false } } },
        inputs: { publish_marketplace: scenario.manual ?? false },
        needs: { metadata: { result: 'success' }, collect: { result: 'success' } },
        always: () => true,
        startsWith: (value: string, prefix: string) => value.startsWith(prefix)
      };
      const publish = triggered && !!vm.runInNewContext(workflow.jobs['publish-marketplace'].if, context);
      assert.strictEqual(publish, scenario.publish ?? false);
      const download = workflow.jobs.collect.steps.find((step: any) => step.name === 'Download prepared release packages');
      assert.strictEqual(triggered && !!vm.runInNewContext(download.if, context),
        triggered && scenario.event === 'release');
      if (publish) {
        const expression = workflow.jobs.metadata.outputs.channel.slice(3, -2);
        assert.strictEqual(vm.runInNewContext(expression, context), scenario.event === 'release' ? 'release' : 'prerelease');
      }
    });
  }

  test('stable releases validate uploaded assets without rebuilding any platform', () => {
    const context = {
      github: { event_name: 'release', ref: 'refs/tags/v2.6.0' },
      needs: { metadata: { result: 'success' }, packages: { result: 'skipped' } },
      always: () => true,
      startsWith: (value: string, prefix: string) => value.startsWith(prefix)
    };
    assert.strictEqual(vm.runInNewContext(workflow.jobs.packages.if, context), false);
    assert.strictEqual(vm.runInNewContext(workflow.jobs.collect.if, context), true);
    context.needs.metadata.result = 'failure';
    assert.strictEqual(vm.runInNewContext(workflow.jobs.collect.if, context), false);
  });

  test('manual Windows/Linux builds do not allocate a macOS runner', () => {
    const expression = workflow.jobs.packages.strategy.matrix.include.trim().slice(3, -2);
    const matrix = vm.runInNewContext(expression, {
      inputs: { platforms: 'windows-linux' },
      github: { event_name: 'workflow_dispatch', ref: 'refs/heads/release' },
      startsWith: (value: string, prefix: string) => value.startsWith(prefix),
      fromJSON: JSON.parse
    });
    assert.deepStrictEqual(matrix.map((entry: any) => entry.target), ['win32-x64', 'linux-x64']);
  });

  for (const state of ['draft', 'published', 'missing', 'forbidden']) {
    test(`draft creation handles an existing ${state} release safely`, async () => {
      const script = workflow.jobs['draft-release'].steps.find((step: any) => step.id === 'existing-release').with.script;
      let draft: boolean | undefined;
      const context = {
        context: { repo: { owner: 'anno-mods', repo: 'vscode-anno' }, ref: 'refs/tags/v2.5.0' },
        core: { setOutput: (_key: string, value: boolean) => { draft = value; } },
        github: { rest: { repos: { getReleaseByTag: async () => {
          if (state === 'missing' || state === 'forbidden') { throw Object.assign(new Error(state), { status: state === 'missing' ? 404 : 403 }); }
          return { data: { draft: state === 'draft' } };
        } } } }
      };
      const work = vm.runInNewContext(`(async () => { ${script} })()`, context);
      if (state === 'forbidden') { await assert.rejects(work); }
      else { await work; assert.strictEqual(draft, state !== 'published'); }
    });
  }
});
