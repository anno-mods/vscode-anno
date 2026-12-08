import * as fs from 'fs';
import * as jsonc from 'jsonc-parser';
import * as path from 'path';
import * as vscode from 'vscode';
import * as anno from '../anno';

const languagePatterns = [
  '**/data/base/config/{engine,export,game,gui}/**/*.xml',
  '**/data/config/{engine,export,game,gui}/**/*.xml',
  '**/*.include.xml'
];
const legacySchema = /^https:\/\/raw\.githubusercontent\.com\/anno-mods\/vscode-anno(?:-modding-tools)?\/main\/generated\/assets\.xsd$/;
const remoteModinfoSchema = /^https:\/\/raw\.githubusercontent\.com\/anno-mods\/vscode-anno(?:-modding-tools)?\/main\/languages\/modinfo-schema\.json$/;
const installedModinfoSchema = /\/jakobharder\.anno-modding-tools-[^/]+\/languages\/modinfo-schema\.json$/i;
const legacyPatterns = new Set(['data/config/{engine,export,game,gui}/**/*.xml', '{assets*,*.include}.xml']);
const pending = new Map<string, Promise<void>>();
let modinfoSchemaUrl: string;

/** Migrate extension-owned settings while preserving unrelated schemas and overrides. */
export function migrateSettings(content: string, languageMode: boolean, modinfoSchema: boolean, schemaUrl: string): string {
  const errors: jsonc.ParseError[] = [];
  const settings = jsonc.parse(content, errors, { allowTrailingComma: true }) ?? {};
  if (errors.length || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Workspace settings contain invalid JSON.');
  }
  const edits: { path: (string | number)[]; value: any }[] = [];
  const associations = { ...settings['files.associations'] };
  for (const pattern of languagePatterns) {
    if (languageMode && associations[pattern] === undefined) {
      edits.push({ path: ['files.associations', pattern], value: 'anno-xml' });
    }
    else if (!languageMode && associations[pattern] === 'anno-xml') {
      edits.push({ path: ['files.associations', pattern], value: undefined });
    }
  }
  const xmlSchemas = settings['xml.fileAssociations'];
  if (Array.isArray(xmlSchemas)) {
    for (let index = xmlSchemas.length - 1; index >= 0; index--) {
      const entry = xmlSchemas[index];
      if (legacyPatterns.has(entry?.pattern) && legacySchema.test(entry?.systemId ?? '')) {
        edits.push({ path: ['xml.fileAssociations', index], value: undefined });
      }
    }
  }
  if (modinfoSchema) {
    const schemas: any[] = Array.isArray(settings['json.schemas']) ? settings['json.schemas'] : [];
    for (let index = 0; index < schemas.length; index++) {
      const url = schemas[index]?.url;
      if (typeof url === 'string' && url !== schemaUrl && (remoteModinfoSchema.test(url) || installedModinfoSchema.test(url))) {
        edits.push({ path: ['json.schemas', index, 'url'], value: schemaUrl });
      }
    }
    const index = schemas.findIndex(entry => Array.isArray(entry.fileMatch) && entry.fileMatch.includes('/modinfo.json'));
    const existing = schemas[index];
    if (existing && !existing.fileMatch.includes('/modinfo.jsonc')) {
      edits.push({ path: ['json.schemas', index, 'fileMatch', -1], value: '/modinfo.jsonc' });
    }
    else if (!existing) {
      edits.push({ path: ['json.schemas', -1], value: { fileMatch: ['/modinfo.json', '/modinfo.jsonc'],
        url: schemaUrl } });
    }
  }
  for (const edit of edits) {
    content = jsonc.applyEdits(content, jsonc.modify(content, edit.path, edit.value,
      { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
  }
  return content;
}

export function activate(context: vscode.ExtensionContext) {
  modinfoSchemaUrl = vscode.Uri.file(context.asAbsolutePath('languages/modinfo-schema.json')).toString();
  context.subscriptions.push(
    vscode.workspace.onDidCreateFiles(e => {
      for (const file of e.files) { if (anno.isModinfoFile(file.fsPath)) { void refreshFolderSchemas(file); } }
    }),
    vscode.workspace.onDidRenameFiles(e => {
      for (const file of e.files) { if (anno.isModinfoFile(file.newUri.fsPath)) { void refreshFolderSchemas(file.newUri); } }
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('anno.workspaceCustomXmlLanguage') || e.affectsConfiguration('anno.workspaceSchemas')) {
        refreshSchemas();
      }
    })
  );
  refreshSchemas();
}

export function refreshSchemas() {
  for (const folder of vscode.workspace.workspaceFolders ?? []) { void refreshFolderSchemas(folder.uri); }
}

export async function refreshFolderSchemas(scopeUri: vscode.Uri): Promise<void> {
  const folder = vscode.workspace.getWorkspaceFolder(scopeUri);
  if (!folder || folder.uri.scheme !== 'file') { return; }
  const key = folder.uri.toString();
  const previous = pending.get(key) ?? Promise.resolve();
  const update = previous.then(async () => {
    try {
      const files = await vscode.workspace.findFiles(new vscode.RelativePattern(folder, '**/modinfo.{json,jsonc}'),
        new vscode.RelativePattern(folder, '**/node_modules/**'), 1);
      if (!files.length) { return; }
      const config = vscode.workspace.getConfiguration('anno', scopeUri);
      const target = path.join(folder.uri.fsPath, '.vscode', 'settings.json');
      const original = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '{}\n';
      const updated = migrateSettings(original, config.get<boolean>('workspaceCustomXmlLanguage') ?? true,
        config.get<boolean>('workspaceSchemas') ?? true, modinfoSchemaUrl);
      if (updated !== original) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, updated, 'utf8');
      }
    }
    catch (error) {
      void vscode.window.showWarningMessage(`Failed to update workspace XML settings: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  pending.set(key, update);
  await update;
  if (pending.get(key) === update) { pending.delete(key); }
}
