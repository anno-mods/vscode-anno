/* eslint-disable @typescript-eslint/naming-convention */
import * as assert from 'assert';
import type * as vscode from 'vscode';
import { getSetting, inspectSetting, migrate1800Settings } from '../../editor/settings';

type Values = { globalValue?: unknown; workspaceValue?: unknown; workspaceFolderValue?: unknown; defaultValue?: unknown };
const targets = { Global: 1, Workspace: 2, WorkspaceFolder: 3 } as typeof vscode.ConfigurationTarget;

function fixture() {
  const values = new Map<string, Record<string, Values>>([['', {}], ['first', {}], ['second', {}]]);
  const updates: { folder: string; key: string; value: unknown; target: number }[] = [];
  const errors: string[] = [];
  let fail = false;
  let failedKey: string | undefined;
  const config = (folder = '') => ({
    inspect: (key: string) => values.get(folder)?.[key],
    get: (key: string) => {
      const value = values.get(folder)?.[key];
      return value?.workspaceFolderValue ?? value?.workspaceValue ?? value?.globalValue ?? value?.defaultValue;
    },
    update: async (key: string, value: unknown, target: number) => {
      if (fail || key === failedKey) { throw new Error('read-only settings'); }
      updates.push({ folder, key, value, target });
      const entries = values.get(folder)!;
      const level = target === 1 ? 'globalValue' : target === 2 ? 'workspaceValue' : 'workspaceFolderValue';
      (entries[key] ??= {})[level] = value;
    }
  } as unknown as vscode.WorkspaceConfiguration);
  const workspace = {
    workspaceFolders: [{ uri: { fsPath: 'first' } }, { uri: { fsPath: 'second' } }],
    getConfiguration: (_name: string, uri?: { fsPath: string }) => config(uri?.fsPath)
  } as unknown as typeof vscode.workspace;
  return { values, updates, errors, config, workspace, fail: (key?: string) => { if (key) { failedKey = key; } else { fail = true; } },
    migrate: () => migrate1800Settings(workspace, targets, message => errors.push(message)) };
}

suite('1800 settings migration', () => {
  test('moves all aliases at their original scopes and is idempotent', async () => {
    const h = fixture();
    h.values.set('', { rdaFolder: { globalValue: '/game', workspaceValue: '/workspace-game' }, modsFolder: { globalValue: '/mods' } });
    h.values.set('first', { autoGuid: { workspaceFolderValue: 200 } });
    h.values.set('second', { autoGuid: { workspaceFolderValue: 300 } });
    await h.migrate();
    assert.deepStrictEqual(h.updates, [
      { folder: '', key: '1800.gamePath', value: '/game', target: 1 },
      { folder: '', key: 'rdaFolder', value: undefined, target: 1 },
      { folder: '', key: '1800.gamePath', value: '/workspace-game', target: 2 },
      { folder: '', key: 'rdaFolder', value: undefined, target: 2 },
      { folder: '', key: '1800.modsFolder', value: '/mods', target: 1 },
      { folder: '', key: 'modsFolder', value: undefined, target: 1 },
      { folder: 'first', key: '1800.autoGuid', value: 200, target: 3 },
      { folder: 'first', key: 'autoGuid', value: undefined, target: 3 },
      { folder: 'second', key: '1800.autoGuid', value: 300, target: 3 },
      { folder: 'second', key: 'autoGuid', value: undefined, target: 3 }
    ]);
    assert.strictEqual(h.values.get('first')!.autoGuid.workspaceFolderValue, undefined);
    await h.migrate();
    assert.strictEqual(h.updates.length, 10);
  });

  test('preserves explicit new values including empty paths and disabled counters', async () => {
    const h = fixture();
    h.values.set('', {
      rdaFolder: { globalValue: '/old' }, '1800.gamePath': { globalValue: '' },
      autoGuid: { globalValue: 123 }, '1800.autoGuid': { globalValue: 0 }
    });
    await h.migrate();
    assert.strictEqual(h.updates.length, 2);
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), '');
    assert.strictEqual(inspectSetting(h.config(), '1800.autoGuid')?.globalValue, 0);
  });

  test('merges per scope, with new values taking precedence only within the same scope', () => {
    const h = fixture();
    h.values.set('', { rdaFolder: { workspaceValue: '/workspace-old' }, '1800.gamePath': { globalValue: '/user-new' } });
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), '/workspace-old');
    h.values.get('')!['1800.gamePath'].workspaceValue = '/workspace-new';
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), '/workspace-new');
    h.values.get('')!.rdaFolder.workspaceFolderValue = '/folder-old';
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), '/folder-old');
  });

  test('keeps legacy settings usable if migration cannot write', async () => {
    const h = fixture();
    h.values.set('', { rdaFolder: { globalValue: '/old' }, modsFolder: { workspaceValue: '/old-mods' } });
    h.fail();
    await h.migrate();
    assert.strictEqual(h.errors.length, 2);
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), '/old');
    assert.strictEqual(getSetting(h.config(), '1800.modsFolder'), '/old-mods');
  });

  test('a failed legacy cleanup leaves both saved values usable', async () => {
    const h = fixture();
    h.values.set('', { rdaFolder: { globalValue: '/old' } });
    h.fail('rdaFolder');
    await h.migrate();
    assert.strictEqual(h.errors.length, 1);
    assert.strictEqual(h.values.get('')!['1800.gamePath'].globalValue, '/old');
    assert.strictEqual(h.values.get('')!.rdaFolder.globalValue, '/old');
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), '/old');
  });

  test('resetting migrated values stays reset after another activation', async () => {
    const h = fixture();
    h.values.set('', { rdaFolder: { globalValue: '/old' }, autoGuid: { workspaceValue: 123 } });
    await h.migrate();
    await h.config().update('1800.gamePath', undefined, targets.Global);
    await h.config().update('1800.autoGuid', undefined, targets.Workspace);
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), undefined);
    assert.strictEqual(inspectSetting(h.config(), '1800.autoGuid')?.workspaceValue, undefined);
    await h.migrate();
    assert.strictEqual(getSetting(h.config(), '1800.gamePath'), undefined);
    assert.strictEqual(inspectSetting(h.config(), '1800.autoGuid')?.workspaceValue, undefined);
  });

  test('does not copy defaults into user settings', async () => {
    const h = fixture();
    h.values.set('', { autoGuid: { defaultValue: 0 } });
    await h.migrate();
    assert.strictEqual(h.updates.length, 0);
  });
});
