import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { randomBytes } from 'crypto';
import * as channel from '../channel';
import * as anno from '../../anno';
import { GamePaths } from '../../editor/gamePaths';
import { ARCHIVE_SCHEME, archiveSource } from '../../data/archiveUri';
import { ModRegistry } from '../../data/modRegistry';
import { prunePreviewCache } from '../../utils/previewCache';
import { previewUpdates, PreviewNode } from '../cfgPreview/scene';

let activePreviews = 0;
const fileKey = (file: string) => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);

export class CfgPreviewCommand {
  static register(context: vscode.ExtensionContext): vscode.Disposable[] {
    return [vscode.commands.registerCommand('anno-modding-tools.previewCfg', async (uri?: vscode.Uri) => {
      uri ??= vscode.window.activeTextEditor?.document.uri;
      if (!uri || !['file', ARCHIVE_SCHEME].includes(uri.scheme) || !/\.(cfg(?:\.yaml)?|prp)$/i.test(uri.fsPath)) {
        await vscode.window.showErrorMessage('Open an Anno 1800 CFG, CFG YAML or PRP file to preview it.'); return;
      }
      const mounted = uri.scheme === ARCHIVE_SCHEME ? archiveSource(uri) : undefined;
      if (mounted && mounted.version !== anno.GameVersion.Anno7) {
        await vscode.window.showErrorMessage('CFG preview currently supports Anno 1800.'); return;
      }
      const filename = mounted ? path.join(mounted.source, mounted.relative) : uri.fsPath;
      const root = mounted ? mounted.source : anno.findModRoot(filename), mod = mounted ? undefined : anno.ModInfo.read(root);
      if (mod && mod.game !== anno.GameVersion.Anno7) {
        await vscode.window.showErrorMessage('CFG preview currently supports Anno 1800.'); return;
      }
      const options = { version: anno.GameVersion.Anno7, filePath: filename };
      const cachePath = vscode.Uri.joinPath(context.globalStorageUri, 'cfg-preview', 'v1').fsPath;
      await fs.promises.mkdir(cachePath, { recursive: true });
      const cache = vscode.Uri.file(await fs.promises.realpath(cachePath));
      const openedAt = Date.now();
      const panel = vscode.window.createWebviewPanel('anno.cfgPreview', `Preview: ${path.basename(filename)}`, vscode.ViewColumn.Active,
        { enableScripts: true, localResourceRoots: [cache, vscode.Uri.joinPath(context.extensionUri, 'dist')] });
      panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'images', 'anno-cfg.svg');
      activePreviews++;
      let disposed = false, running = false, again = false, loadId = 0;
      let timings: { id: number; started: number; discoveryMs: number; preparationMs: number } | undefined;
      let finishMain: ((shown: boolean) => void) | undefined;
      let mainFailure: string | undefined;
      let refreshTimer: NodeJS.Timeout | undefined;
      let dependencies = new Set([fileKey(filename)]), gameDirectories = new Set<string>();
      const watchers = new Map<string, vscode.FileSystemWatcher>();
      const scheduleRefresh = () => {
        clearTimeout(refreshTimer!);
        refreshTimer = setTimeout(() => { if (!disposed) { void refresh(); } }, 200);
      };
      const changed = (resource: vscode.Uri) => {
        const file = fileKey(resource.fsPath), directory = path.dirname(file);
        if (dependencies.has(file) || [...dependencies].some(dependency => dependency.startsWith(file + path.sep))
          || gameDirectories.has(directory) && /(?:\.rda$|^file(?:_h)?\.db$)/i.test(path.basename(file))) { scheduleRefresh(); }
      };
      const watch = (folder: string) => {
        let directory = fileKey(folder);
        while (!fs.existsSync(directory)) {
          const parent = path.dirname(directory); if (parent === directory) { return; } directory = parent;
        }
        if (path.dirname(directory) === directory || watchers.has(directory)) { return; }
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(directory, '**/*'));
        watcher.onDidChange(changed); watcher.onDidCreate(changed); watcher.onDidDelete(changed); watchers.set(directory, watcher);
      };
      const dependency = (file: string) => {
        if (disposed || mounted) { return; } dependencies.add(fileKey(file)); watch(path.dirname(file));
      };
      const nonce = randomBytes(16).toString('hex');
      const script = panel.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'dist', 'cfgPreview.js'));
      panel.webview.html = `<!doctype html><html><head><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src ${panel.webview.cspSource} blob: data:; connect-src ${panel.webview.cspSource}; worker-src blob:;">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>body{margin:0;overflow:hidden;background:var(--vscode-editor-background);color:var(--vscode-editor-foreground);font:13px var(--vscode-font-family)}canvas{display:block}header{position:absolute;top:10px;left:12px;right:12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}label{white-space:nowrap;display:flex;align-items:center;gap:3px}input{accent-color:var(--vscode-focusBorder)}button{background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;padding:5px 10px;cursor:pointer}#status{flex:1;min-width:180px}details{position:absolute;bottom:10px;left:12px;right:12px;max-height:30%;overflow:auto;background:var(--vscode-editor-background)}pre{white-space:pre-wrap}#error{position:absolute;top:85px;left:12px;right:12px;white-space:pre-wrap}</style></head>
        <body><header><span id="status">Loading model…</span><label><input id="props" type="checkbox">Props</label><label><input id="foliage" type="checkbox">Foliage</label><label><input id="ground" type="checkbox">Ground decal</label><label><input id="construction" type="checkbox">Construction area</label><button id="frame" title="Reset camera">Reset</button><button id="refresh">Refresh</button></header><div id="error"></div><details id="warnings" hidden><summary></summary><pre></pre></details><script nonce="${nonce}" src="${script}"></script></body></html>`;
      const resources = (node: PreviewNode): PreviewNode => ({ ...node,
        mesh: node.mesh ? panel.webview.asWebviewUri(vscode.Uri.file(node.mesh)).toString() : undefined,
        materials: node.materials?.map(m => ({ ...m, texture: m.texture ? panel.webview.asWebviewUri(vscode.Uri.file(m.texture)).toString() : undefined })),
        children: node.children.map(resources) });
      const materialResources = (materials: NonNullable<PreviewNode['materials']>) => materials.map(m => ({ ...m,
        texture: m.texture ? panel.webview.asWebviewUri(vscode.Uri.file(m.texture)).toString() : undefined }));
      const refresh = async () => {
        if (disposed) { return; }
        if (running) { again = true; finishMain?.(false); return; }
        running = true;
        const started = Date.now(), id = ++loadId;
        await panel.webview.postMessage({ type: 'loading', loadId: id });
        try {
          const mod = mounted ? undefined : anno.ModInfo.read(root);
          if (mod && mod.game !== anno.GameVersion.Anno7) { throw new Error('CFG preview currently supports Anno 1800.'); }
          dependencies = new Set([fileKey(filename)]); dependency(filename);
          if (!mounted) {
            dependency(path.join(root, 'modinfo.json'));
            dependency(path.join(root, 'modinfo.jsonc'));
          }
          const gamePath = mounted?.source ?? GamePaths.getGamePath(options);
          gameDirectories = new Set(gamePath ? [gamePath, path.join(gamePath, 'maindata'), path.join(gamePath, 'addondata')].map(fileKey) : []);
          if (gamePath) {
            try { if (fs.statSync(gamePath).isFile()) { dependency(gamePath); } else { gameDirectories.forEach(watch); } }
            catch { /* Missing sources are reported by asset preparation. */ }
          }
          if (!mounted) {
            await ModRegistry.useAsync(GamePaths.getModsFolder(options));
            await ModRegistry.useAsync(root, true);
          }
          const roots = mounted ? [] : [root, ...(mod ? ModRegistry.resolveDependencies(mod).mods.slice().reverse().map(m => m.path) : [])];
          const document = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri!.toString());
          const preparedAt = Date.now();
          for await (const update of previewUpdates(filename, { roots, gamePath,
            cache: cache.fsPath, external: context.asAbsolutePath('./external'), dependency, log: message => channel.log(message),
            readText: async file => {
              if (mounted) {
                const relative = path.relative(mounted.source, file).split(path.sep).join('/');
                if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) { throw new Error('CFG source is outside the mounted game data'); }
                try { return Buffer.from(await vscode.workspace.fs.readFile(uri!.with({ path: '/' + relative }))).toString('utf8'); }
                catch (error: any) { if (error.code === 'FileNotFound') { error.code = 'ENOENT'; } throw error; }
              }
              return vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && fileKey(d.uri.fsPath) === fileKey(file))?.getText() ?? fs.promises.readFile(file, 'utf8');
            } }, document?.getText())) {
            if (disposed || again) { break; }
            if (update.type === 'main') {
              timings = { id, started, discoveryMs: preparedAt - started, preparationMs: Date.now() - preparedAt };
              mainFailure = undefined;
              const displayed = new Promise<boolean>(resolve => {
                const timer = setTimeout(() => finishMain?.(false), 30000);
                finishMain = shown => { clearTimeout(timer); finishMain = undefined; resolve(shown); };
              });
              await panel.webview.postMessage({ type: 'scene', loadId: id, ...update.scene,
                propsPending: update.propsPending, root: resources(update.scene.root) });
              // Do not resume the generator (and therefore read any props) until
              // the webview acknowledges the main building's first draw.
              if (!(await displayed)) {
                if (!disposed && !again) { throw new Error(mainFailure ?? 'Timed out while displaying the model preview'); }
                break;
              }
            } else if (update.type === 'prop') {
              await panel.webview.postMessage({ ...update, loadId: id, node: update.node ? resources(update.node) : undefined });
            } else if (update.type === 'materials') {
              await panel.webview.postMessage({ ...update, loadId: id, materials: materialResources(update.materials) });
            } else {
              await panel.webview.postMessage({ ...update, loadId: id });
            }
          }
        } catch (error: any) {
          if (!disposed && !again) { await panel.webview.postMessage({ type: 'error', loadId: id, message: error.message }); }
        } finally {
          finishMain?.(false);
          running = false;
          for (const [directory, watcher] of watchers) {
            if (![...dependencies, ...gameDirectories].some(file => file === directory || file.startsWith(directory + path.sep))) {
              watcher.dispose(); watchers.delete(directory);
            }
          }
          if (again) { again = false; void refresh(); }
          if (!activePreviews) { void prunePreviewCache(cache.fsPath); }
        }
      };
      const messages = panel.webview.onDidReceiveMessage(message => {
        if (message?.type === 'ready') {
          channel.log(`CFG preview ${path.basename(filename)}: webview startup ${Date.now() - openedAt} ms`);
          void refresh();
        } else if (message?.type === 'refresh') { void refresh(); }
        else if (message?.type === 'loaded' && timings && timings.id === message.loadId && Number.isFinite(message.viewMs)) {
          finishMain?.(true);
          channel.log(`CFG preview ${path.basename(filename)} main: discovery ${timings.discoveryMs} ms, preparation ${timings.preparationMs} ms, view ${Math.round(message.viewMs)} ms, total ${Date.now() - timings.started} ms (${message.models} models)`);
        } else if (message?.type === 'failed' && timings?.id === message.loadId) {
          mainFailure = String(message.message); finishMain?.(false);
        } else if (message?.type === 'completed' && timings && timings.id === message.loadId) {
          channel.log(`CFG preview ${path.basename(filename)} complete: total ${Date.now() - timings.started} ms (${message.models} models, ${message.uniqueMeshes ?? '?'} unique meshes, ${message.uniqueTextures ?? '?'} unique textures)`);
        }
      });
      const saved = vscode.workspace.onDidSaveTextDocument(document => {
        if (dependencies.has(fileKey(document.uri.fsPath))) { scheduleRefresh(); }
      });
      panel.onDidDispose(() => { disposed = true; clearTimeout(refreshTimer!); finishMain?.(false); activePreviews--; messages.dispose(); saved.dispose();
        watchers.forEach(watcher => watcher.dispose()); watchers.clear();
        if (!activePreviews && !running) { void prunePreviewCache(cache.fsPath); } });
      context.subscriptions.push(panel);
    })];
  }
}
