import * as path from 'path';
import * as vscode from 'vscode';

import * as anno from '../anno';
import * as workspaceMods from '../data/workspaceMods';
import { isScanExcluded, scanExcludeGlobs, scanExcludePatterns } from '../data/workspaceScan';

let pathDiag: vscode.DiagnosticCollection;
/** Counts whole-workspace scans, so a scan still running stops when a newer one starts. */
let workspaceScans = 0;
/** How long a scan may hold the extension host before it lets other work run. */
const SCAN_SLICE_MS = 25;

/** Resolves when the first workspace scan is done. */
export function activate(context: vscode.ExtensionContext): Promise<void> {
  pathDiag = vscode.languages.createDiagnosticCollection('path-rules');
  context.subscriptions.push(pathDiag);

  const firstScan = scanEntireWorkspace();
  context.subscriptions.push(workspaceMods.onDidChange(() => { void scanEntireWorkspace(); }));

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      scanEntireWorkspace();
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidCreateFiles(async (e) => {
      await scanUris(included(e.files));
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidRenameFiles(async (e) => {
      // Sub-files of moved folders are not tracked.
      // Re-run the entire workspace if more files have been removed than the event has.

      var count = 0;
      for (const r of e.files) {
        count += removeFiles(r.oldUri, pathDiag);
      }
      if (count === e.files.length) {
        const newUris = e.files.map(f => f.newUri);
        await scanUris(included(newUris));
      }
      else {
        await scanEntireWorkspace();
      }
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidDeleteFiles((e) => {
      for (const uri of e.files) {
        removeFiles(uri, pathDiag);
      }
    })
  );

  // modinfo.json changes
  vscode.workspace.onDidSaveTextDocument(document => {
    if ((document.languageId === 'json' || document.languageId === 'jsonc')
        && anno.isModinfoFile(document.fileName)) {
      scanEntireWorkspace();
    }
  });

  return firstScan;
}

async function scanEntireWorkspace() {
  const scan = ++workspaceScans;
  const excludeGlobs = await getFilesExcludeGlob();
  const roots = await workspaceMods.roots();
  const uris = (await Promise.all(roots.map(root => vscode.workspace.findFiles(new vscode.RelativePattern(root, '**/*'), excludeGlobs)))).flat();
  if (scan !== workspaceScans) {
    return;
  }
  // Remove warnings for mods that have moved or lost their manifest.
  const active = new Set(uris.map(uri => uri.toString()));
  pathDiag.forEach(uri => { if (!active.has(uri.toString())) { pathDiag.delete(uri); } });
  await scanUris(uris, () => scan === workspaceScans);
}

/** Checks the files in slices, so a large workspace does not block the extension host,
 * and publishes each slice's changes in one update.
 */
async function scanUris(uris: readonly vscode.Uri[], isCurrent: () => boolean = () => true) {
  anno.ModInfoCache.clear();
  const scan: ScanCache = { roots: new Map(), modInfos: new Map() };
  let changes: [vscode.Uri, vscode.Diagnostic[] | undefined][] = [];
  let sliceStart = Date.now();

  for (const uri of uris) {
    if (uri.scheme !== 'file') {
      continue;
    }

    if (Date.now() - sliceStart > SCAN_SLICE_MS) {
      if (changes.length) {
        pathDiag.set(changes);
        changes = [];
      }
      await new Promise(resolve => setImmediate(resolve));
      if (!isCurrent()) {
        return;
      }
      sliceStart = Date.now();
    }

    const diags = computePathDiagnostics(uri, scan);
    if (diags.length > 0) {
      changes.push([uri, diags]);
    }
    else if (pathDiag.has(uri)) {
      changes.push([uri, undefined]);
    }
  }

  if (changes.length) {
    pathDiag.set(changes);
  }
  anno.ModInfoCache.clear();
}

/** Lookups shared by the files of one scan. */
interface ScanCache {
  roots: anno.ModRootCache;
  modInfos: Map<string, anno.ModInfo | undefined>;
}

function computePathDiagnostics(uri: vscode.Uri, scan: ScanCache): vscode.Diagnostic[] {
  const issues: vscode.Diagnostic[] = [];

  const modRoot = anno.findModRoot(uri.fsPath, scan.roots);
  const relativePath = path.relative(modRoot, uri.fsPath).replace(/\\/g, '/');
  if (!scan.modInfos.has(modRoot)) {
    scan.modInfos.set(modRoot, anno.ModInfo.read(modRoot));
  }
  const modInfo = scan.modInfos.get(modRoot);

  if (relativePath.startsWith('data/')) {
    if (/\s/.test(relativePath)) {
      issues.push(makePathDiagnostic(`Path contains spaces: \`${relativePath}\``, vscode.DiagnosticSeverity.Warning));
    }

    if (/[A-Z]/.test(relativePath)) {
      const severity = modInfo?.game === anno.GameVersion.Anno8 ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
      issues.push(makePathDiagnostic(`Avoid uppercase characters in path: \`${relativePath}\``, severity));
    }

    if (relativePath.startsWith('data/modgraphics/') || relativePath.startsWith('data/base/modgraphics/')) {
      const severity = modInfo?.game === anno.GameVersion.Anno8 ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information;
      issues.push(makePathDiagnostic(`\`modgraphics/\` is prone to collisions. Use a more unique name.`,
        severity));
    }
  }

  if (uri.fsPath.endsWith('.lua') && relativePath.startsWith('ubi/')) {
    var creatorName = modInfo ? modInfo.id.split('-').slice(-1)[0] : undefined;
    if (creatorName !== 'ubi') {
      issues.push(makePathDiagnostic(`\`ubi/\` for scripts is prone to collisions. Use a more unique name.`,
        vscode.DiagnosticSeverity.Warning));
    }
  }

  return issues;
}

function makePathDiagnostic(message: string, severity: vscode.DiagnosticSeverity): vscode.Diagnostic {
  const range = new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 0));
  const d = new vscode.Diagnostic(range, message, severity);
  d.source = 'path-rules';
  return d;
}

async function getFilesExcludeGlob(): Promise<string | undefined> {
  const cfg = vscode.workspace.getConfiguration('files');
  const excludes = cfg.get<Record<string, boolean>>('exclude') ?? {};
  const on = Object.entries(excludes).filter(([, v]) => v).map(([k]) => k);
  on.push(...scanExcludeGlobs(scanExcludePatterns(vscode.workspace.getConfiguration('anno').get('scanExclude'))));
  on.push("**/node_modules,**/.git,**/.*");
  return "{" + on.join(',') + "}";
}

/** Drop files under `anno.scanExclude`. Whole-workspace scans already leave them out of the search. */
function included(uris: readonly vscode.Uri[]): readonly vscode.Uri[] {
  const patterns = scanExcludePatterns(vscode.workspace.getConfiguration('anno').get('scanExclude'));
  return uris.filter(uri => {
    if (!workspaceMods.contains(uri)) { return false; }
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return !folder || !isScanExcluded(path.relative(folder.uri.fsPath, uri.fsPath), patterns);
  });
}

function removeFiles(uri: vscode.Uri, diag: vscode.DiagnosticCollection) {
  diag.delete(uri);

  if (uri.scheme !== 'file') {
    return 1;
  }

  const sep = path.sep;
  const ensureTrailingSep = (p: string) => (p.endsWith(sep) ? p : p + sep);
  const normalize = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

  // Using a trailing separator ensures we only match children, not siblings
  // with the same prefix (e.g., "/foo/bar" vs "/foo/barista").
  const prefix = normalize(ensureTrailingSep(uri.fsPath));

  const toDelete: vscode.Uri[] = [];
  diag.forEach((u /*, _diags */) => {
    if (u.scheme !== 'file') return;
    if (normalize(u.fsPath).startsWith(prefix)) {
      toDelete.push(u);
    }
  });

  toDelete.forEach(u => diag.delete(u));

  return toDelete.length;
}
