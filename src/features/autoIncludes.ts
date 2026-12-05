import * as path from 'path';
import * as sax from 'sax';
import * as glob from 'glob';
import * as vscode from 'vscode';

import { findModRoot, GameVersion } from '../anno';
import * as editor from '../editor';
import * as workspaceMods from '../data/workspaceMods';
import * as logger from '../utils/logger';
import { isScanExcluded, scanExcludeGlobs, scanExcludePatterns, skipWorkspaceDirectory } from '../data/workspaceScan';
import { mayHaveAutoInclude } from '../data/autoIncludeProbe';
import { parseXml, XmlNode } from '../languages/xml/assetContext';

export interface AutoIncludeBlock {
  start: number;
  end: number;
  pattern: string;
  indent: string;
}

export interface AutoIncludeEdit {
  start: number;
  end: number;
  text: string;
}

// Match entire comments, skipping CDATA so examples inside it are never active.
function comments(text: string) {
  return [...text.matchAll(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g)]
    .filter(match => match[0].startsWith('<!--'));
}

export function hasAutoInclude(text: string): boolean {
  if (!/auto include/i.test(text)) { return false; }
  return comments(text).some(match => /^<!--\s*auto include\s*:/i.test(match[0]));
}

export function canOfferAutoInclude(file: string, text: string, offset?: number): boolean {
  if (!['assets.xml', 'assets_.xml'].includes(path.basename(file)) || hasAutoInclude(text)) { return false; }
  if (offset === undefined) { return true; }
  const tree = parseXml(text);
  if (tree.excluded.some(range => range.start <= offset && offset < range.end)) { return false; }
  const containing = (nodes: XmlNode[]): XmlNode | undefined => {
    for (const node of nodes) {
      if (!node.selfClosing && node.openEnd <= offset && offset <= (node.closeStart ?? node.end)) {
        return containing(node.children) ?? node;
      }
    }
    return undefined;
  };
  let parent = containing(tree.roots);
  // Includes belong only to the patch root or arbitrarily nested Groups.
  while (parent?.name === 'Group') { parent = parent.parent; }
  return parent?.name === 'ModOps' && parent.parent === undefined;
}

export function getAutoIncludeBlocks(text: string): AutoIncludeBlock[] {
  const blocks: AutoIncludeBlock[] = [];
  let pending: AutoIncludeBlock | undefined;
  for (const match of comments(text)) {
    const start = /^<!--\s*auto include\s*:\s*(.*?)\s*-->$/i.exec(match[0]);
    if (start) {
      // Incomplete or nested blocks are left untouched, including while typing.
      if (pending || !start[1]) {
        return [];
      }
      const lineStart = text.lastIndexOf('\n', match.index! - 1) + 1;
      const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
      pending = { start: match.index! + match[0].length, end: 0, pattern: start[1], indent };
    }
    else if (/^<!--\s*\/auto include\s*-->$/i.test(match[0])) {
      if (!pending) {
        return [];
      }
      pending.end = match.index!;
      blocks.push(pending);
      pending = undefined;
    }
  }
  return pending ? [] : blocks;
}

function key(file: string) {
  const normalized = path.posix.normalize(file.replace(/\\/g, '/'));
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function escapeAttribute(file: string) {
  return file.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
}

/** Only replace managed interiors. All markers and manually maintained XML stay byte-for-byte intact. */
export function getAutoIncludeEdits(text: string, filePath: string, blocks: AutoIncludeBlock[], matches: string[][], modRoot: string): AutoIncludeEdit[] {
  if (!blocks.length) {
    return [];
  }
  let manual = text;
  for (const block of [...blocks].reverse()) {
    manual = manual.slice(0, block.start) + manual.slice(block.end);
  }

  const includeKey = (file: string) => {
    const relative = file.replace(/\\/g, '/');
    const base = relative.startsWith('/') ? modRoot : path.dirname(filePath);
    return key(path.resolve(base, relative.replace(/^\/+/, '')));
  };
  const self = key(path.resolve(filePath));
  const included = new Map<string, Set<string>>();
  const inScope = (scope: string) => {
    let files = included.get(scope);
    if (!files) { files = new Set([self]); included.set(scope, files); }
    return files;
  };
  const blockScopes: string[] = [];
  const parser = sax.parser(true);
  const ancestors: { name: string; scope: string }[] = [];
  let nextScope = 0;
  let validLocation = true;
  parser.onopentag = node => {
    let scope = ancestors[ancestors.length - 1]?.scope ?? '';
    // Execution controls can make identical paths run in different contexts.
    // Give each controlled Group its own scope, even when conditions are equal.
    if (node.name === 'Group' && ['Condition', 'MaxRepeat', 'Skip'].some(name => name in node.attributes)) { scope = String(++nextScope); }
    ancestors.push({ name: node.name, scope });
    if (node.name === 'Include' && typeof node.attributes.File === 'string'
      && !['Condition', 'Skip'].some(name => name in node.attributes)) {
      inScope(scope).add(includeKey(node.attributes.File));
    }
  };
  parser.onclosetag = () => { ancestors.pop(); };
  parser.oncomment = comment => {
    if (/^\s*(?:auto include\s*:|\/auto include\s*$)/i.test(comment)) {
      const parent = ancestors[ancestors.length - 1];
      validLocation = validLocation && ancestors[0]?.name === 'ModOps' && (parent?.name === 'ModOps' || parent?.name === 'Group');
      if (/^\s*auto include\s*:\s*(.*?)\s*$/i.test(comment)) { blockScopes.push(parent?.scope ?? ''); }
    }
  };
  // Do not rewrite a document while its surrounding XML is incomplete or invalid.
  try {
    parser.write(manual).close();
  }
  catch {
    return [];
  }
  if (!validLocation) {
    return [];
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const edits: AutoIncludeEdit[] = [];
  blocks.forEach((block, index) => {
    const alreadyIncluded = inScope(blockScopes[index]);
    const files = matches[index].map(file => file.replace(/\\/g, '/'))
      .sort((a, b) => a.localeCompare(b, 'en') || (a < b ? -1 : a > b ? 1 : 0))
      .filter(file => {
        const normalized = includeKey(file);
        if (alreadyIncluded.has(normalized)) {
          return false;
        }
        alreadyIncluded.add(normalized);
        return true;
      });
    const replacement = eol + files.map(file => `${block.indent}<Include File="${escapeAttribute(file)}" />${eol}`).join('') + block.indent;
    if (text.slice(block.start, block.end) !== replacement) {
      edits.push({ start: block.start, end: block.end, text: replacement });
    }
  });
  return edits;
}

function findMatches(pattern: string, cwd: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    if (path.isAbsolute(pattern)) {
      reject(new Error('Auto include patterns must be relative to the XML file.'));
      return;
    }
    glob(pattern, { cwd, nodir: true }, (error, files) => error ? reject(error) : resolve(files));
  });
}

export function activate(context: vscode.ExtensionContext) {
  const indexes = new Map<string, vscode.Uri>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let discoveryTimer: ReturnType<typeof setTimeout> | undefined;
  const discoveryFolders = new Map<string, vscode.Uri>();
  let pending = Promise.resolve();
  let disposed = false;

  const excludes = () => scanExcludePatterns(vscode.workspace.getConfiguration('anno').get('scanExclude'));

  const discoverable = (uri: vscode.Uri) => {
    const workspace = vscode.workspace.getWorkspaceFolder(uri)?.uri;
    if (workspace) {
      const relative = path.relative(workspace.fsPath, uri.fsPath);
      if (relative.split(path.sep).slice(0, -1).some(skipWorkspaceDirectory) || isScanExcluded(relative, excludes())) { return false; }
    }
    for (const version of [GameVersion.Anno5, GameVersion.Anno7, GameVersion.Anno8]) {
      const options = { uri, version };
      if (!editor.isGamePathExtracted(options)) { continue; }
      const gamePath = editor.getGamePath(options);
      if (!gamePath) { continue; }
      const relative = path.relative(path.resolve(gamePath), uri.fsPath);
      if (relative === '' || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) { return false; }
    }
    return true;
  };

  const remember = (uri: vscode.Uri, text: string) => {
    if (uri.scheme !== 'file') {
      return;
    }
    if (hasAutoInclude(text)) {
      indexes.set(uri.toString(), uri);
    }
    else {
      indexes.delete(uri.toString());
    }
  };

  const inspect = async (uri: vscode.Uri) => {
    const open = vscode.workspace.textDocuments.find(document => document.uri.toString() === uri.toString());
    if (open) {
      remember(uri, open.getText());
      return;
    }
    if (!workspaceMods.contains(uri) || !discoverable(uri)) { return; }
    try {
      if (!await mayHaveAutoInclude(uri.fsPath)) { indexes.delete(uri.toString()); return; }
      remember(uri, Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8'));
    }
    catch {
      indexes.delete(uri.toString());
    }
  };

  const refresh = async () => {
    for (const uri of indexes.values()) {
      if (disposed) {
        return;
      }
      try {
        const document = await vscode.workspace.openTextDocument(uri);
        const version = document.version;
        const text = document.getText();
        const blocks = getAutoIncludeBlocks(text);
        const matches = await Promise.all(blocks.map(block => findMatches(block.pattern, path.dirname(uri.fsPath))));
        // Matching is asynchronous: never apply offsets calculated for an older version.
        if (disposed || document.version !== version) {
          continue;
        }
        const edits = getAutoIncludeEdits(text, uri.fsPath, blocks, matches, findModRoot(uri.fsPath));
        if (!edits.length) {
          continue;
        }
        const wasDirty = document.isDirty;
        const edit = new vscode.WorkspaceEdit();
        for (const replacement of edits) {
          edit.replace(uri, new vscode.Range(document.positionAt(replacement.start), document.positionAt(replacement.end)), replacement.text);
        }
        if (await vscode.workspace.applyEdit(edit) && !wasDirty && document.version === version + 1) {
          await document.save();
        }
      }
      catch (error) {
        logger.error(`Updating auto includes failed (${uri.fsPath}): ${error}`);
      }
    }
  };

  const schedule = () => {
    if (disposed) {
      return;
    }
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      // Serialize refreshes so overlapping filesystem events cannot apply stale edits.
      pending = pending.then(refresh).catch(error => logger.error(`Updating auto includes failed: ${error}`));
    }, 200);
  };

  // An explicit exclude replaces the default `files.exclude`, so pass both. Without scan excludes, keep the default.
  const discoveryExclude = () => {
    const patterns = excludes();
    if (!patterns.length) { return undefined; }
    const files = vscode.workspace.getConfiguration('files').get<Record<string, unknown>>('exclude') ?? {};
    const globs = Object.entries(files).filter(([, enabled]) => enabled === true).map(([glob]) => glob);
    return `{${[...globs, ...scanExcludeGlobs(patterns)].join(',')}}`;
  };

  const discover = async (folder?: vscode.Uri) => {
    if (disposed) { return; }
    const roots = folder ? [folder] : await workspaceMods.roots();
    const files = (await Promise.all(roots.map(root => vscode.workspace.findFiles(new vscode.RelativePattern(root, '**/*.xml'), discoveryExclude())))).flat();
    for (const uri of files) {
      if (disposed) {
        return;
      }
      await inspect(uri);
    }
    schedule();
  };

  const scheduleDiscovery = (uri: vscode.Uri) => {
    if (disposed || !discoverable(uri) || skipWorkspaceDirectory(path.basename(uri.fsPath))) { return; }
    // A parent search covers its children, even when create events arrive out of order.
    const folderKey = key(uri.fsPath);
    for (const existing of discoveryFolders.keys()) {
      if (folderKey === existing || folderKey.startsWith(existing + '/')) { return; }
      if (existing.startsWith(folderKey + '/')) { discoveryFolders.delete(existing); }
    }
    discoveryFolders.set(folderKey, uri);
    if (discoveryTimer) { clearTimeout(discoveryTimer); }
    discoveryTimer = setTimeout(() => {
      discoveryTimer = undefined;
      const folders = [...discoveryFolders.values()];
      discoveryFolders.clear();
      pending = pending.then(async () => {
        for (const folder of folders) { await discover(folder); }
      }).catch(error => logger.error(`Finding auto includes failed: ${error}`));
    }, 200);
  };

  // Watch all paths because a pattern may include subdirectories or non-XML files.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const changed = (uri: vscode.Uri) => {
    if (uri.path.toLowerCase().endsWith('.xml')) {
      void inspect(uri).then(schedule).catch(error => logger.error(`${error}`));
    }
    else {
      schedule();
    }
  };
  context.subscriptions.push(
    watcher,
    workspaceMods.onDidChange(() => {
      for (const [id, uri] of indexes) {
        if (!vscode.workspace.textDocuments.some(document => document.uri.toString() === id)) { indexes.delete(id); }
      }
      void discover().catch(error => logger.error(`Finding auto includes failed: ${error}`));
    }),
    watcher.onDidCreate(uri => {
      if (disposed || !workspaceMods.contains(uri) || !discoverable(uri)) { return; }
      void Promise.resolve(vscode.workspace.fs.stat(uri)).then(async stat => {
        if (stat.type & vscode.FileType.Directory) {
          scheduleDiscovery(uri);
        }
        else {
          changed(uri);
        }
      }, () => schedule()).catch(error => logger.error(`${error}`));
    }),
    watcher.onDidChange(changed),
    watcher.onDidDelete(uri => {
      for (const [key, index] of indexes) {
        if (index.fsPath === uri.fsPath || index.fsPath.startsWith(uri.fsPath + path.sep)) {
          indexes.delete(key);
        }
      }
      schedule();
    }),
    vscode.workspace.onDidOpenTextDocument(document => {
      remember(document.uri, document.getText());
      schedule();
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      const wasIndex = indexes.has(event.document.uri.toString());
      remember(event.document.uri, event.document.getText());
      if (wasIndex || indexes.has(event.document.uri.toString())) {
        schedule();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      for (const [key, uri] of indexes) {
        if (!vscode.workspace.getWorkspaceFolder(uri)) {
          indexes.delete(key);
        }
      }
      void discover().catch(error => logger.error(`${error}`));
    }),
    vscode.languages.registerCompletionItemProvider(
      [{ language: 'anno-xml', scheme: 'file', pattern: '**/{assets,assets_}.xml' },
        { language: 'xml', scheme: 'file', pattern: '**/{assets,assets_}.xml' }],
      {
        provideCompletionItems(document, position) {
          if (!canOfferAutoInclude(document.uri.fsPath, document.getText(), document.offsetAt(position))) {
            return [];
          }
          const prefix = document.lineAt(position).text.slice(0, position.character);
          if (!/^\s*(?:<|[a-z_-]*)$/i.test(prefix)) {
            return [];
          }
          const item = new vscode.CompletionItem('auto include', vscode.CompletionItemKind.Snippet);
          item.detail = 'Automatically maintain includes for matching files';
          item.insertText = new vscode.SnippetString('<!-- auto include: ${1:assets_*.xml} -->\n$0\n<!-- /auto include -->');
          const start = prefix.endsWith('<') ? position.translate(0, -1) : document.getWordRangeAtPosition(position)?.start ?? position;
          item.range = new vscode.Range(start, position);
          return [item];
        }
      }, '<'
    ),
    { dispose() {
      disposed = true;
      if (timer) {
        clearTimeout(timer);
      }
      if (discoveryTimer) { clearTimeout(discoveryTimer); }
      discoveryFolders.clear();
      indexes.clear();
    } }
  );

  for (const document of vscode.workspace.textDocuments) {
    remember(document.uri, document.getText());
  }
  void discover().catch(error => logger.error(`Finding auto includes failed: ${error}`));
}
