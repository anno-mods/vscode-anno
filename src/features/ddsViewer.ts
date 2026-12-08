import * as vscode from 'vscode';
import * as fs from 'fs';
import { randomBytes } from 'crypto';
import { prepareDdsPreview } from '../tools/ddsPreview';
import { prunePreviewCache } from '../utils/previewCache';

const viewType = 'anno.ddsViewer';

export function registerDdsViewer(context: vscode.ExtensionContext): void {
  const cache = vscode.Uri.joinPath(context.globalStorageUri, 'dds-preview', 'v1');
  let documents = 0;
  const provider: vscode.CustomReadonlyEditorProvider = {
    openCustomDocument(uri) {
      documents++;
      return { uri, dispose() { if (--documents === 0) { void prunePreviewCache(cache.fsPath); } } };
    },
    async resolveCustomEditor(document, panel, token) {
      panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'images', 'anno-dds.svg');
      await fs.promises.mkdir(cache.fsPath, { recursive: true });
      // Webview resource checks use real paths (macOS /tmp and user storage can
      // be symlinks). Use the same canonical folder for decoding and serving.
      const resolvedCache = vscode.Uri.file(await fs.promises.realpath(cache.fsPath));
      panel.webview.options = { enableScripts: true, localResourceRoots: [resolvedCache] };
      const nonce = randomBytes(16).toString('hex');
      panel.webview.html = `<!doctype html><html><head><meta charset="utf-8"><title>DDS Viewer</title>
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${panel.webview.cspSource}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
        <style>body{margin:0;color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);font:13px var(--vscode-font-family)}header{height:40px;padding:0 12px;display:flex;align-items:center;gap:12px}#status{flex:1}select{color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border:1px solid var(--vscode-dropdown-border)}main{height:calc(100vh - 40px);overflow:auto}main.fit{display:grid;place-items:center}img{display:block;margin:auto;background:conic-gradient(#8884 25%,#bbb4 0 50%,#8884 0 75%,#bbb4 0) 0 0/16px 16px}main.fit img{max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain}#error{white-space:pre-wrap;padding:12px;color:var(--vscode-errorForeground)}[hidden]{display:none!important}</style></head>
        <body><header><span id="status">Loading…</span><label>Zoom <select id="zoom" aria-label="Zoom"><option value="fit">Fit</option>${[25,50,100,200,400,800].map(n => `<option value="${n}">${n}%</option>`).join('')}</select></label></header><div id="error" hidden></div><main class="fit"><img hidden alt="DDS texture"></main>
        <script nonce="${nonce}">const vscode=acquireVsCodeApi(), image=document.querySelector('img'), main=document.querySelector('main'), zoom=document.querySelector('select'), status=document.getElementById('status'), error=document.getElementById('error');
        const state=vscode.getState()||{};zoom.value=state.zoom||'fit';
        function resize(){const fit=zoom.value==='fit', scale=fit?Math.min(1,innerWidth/image.naturalWidth,(innerHeight-40)/image.naturalHeight):Number(zoom.value)/100;main.classList.toggle('fit',fit);image.style.width=image.naturalWidth*scale+'px';image.style.height=image.naturalHeight*scale+'px';image.style.imageRendering=Number(zoom.value)>100?'pixelated':'auto';}addEventListener('resize',resize);
        zoom.onchange=()=>{vscode.setState({zoom:zoom.value});resize();};
        image.onload=()=>{status.textContent=image.naturalWidth+' × '+image.naturalHeight;image.hidden=false;resize();};image.onerror=()=>{status.textContent='';error.hidden=false;error.textContent='Could not display the decoded image.';};
        addEventListener('message',({data})=>{if(data.type==='loading'){status.textContent='Loading…';error.hidden=true;}else if(data.type==='image'){image.src=data.src;}else if(data.type==='error'){status.textContent='';image.hidden=true;error.hidden=false;error.textContent=data.message;}});vscode.postMessage({type:'ready'});</script></body></html>`;
      let disposed = false, generation = 0, timer: NodeJS.Timeout | undefined;
      let conversion: vscode.CancellationTokenSource | undefined;
      const render = async () => {
        if (disposed || token.isCancellationRequested) { return; }
        conversion?.cancel(); conversion?.dispose(); conversion = new vscode.CancellationTokenSource();
        const cancellation = conversion.token;
        const current = ++generation;
        await panel.webview.postMessage({ type: 'loading' });
        try {
          const bytes = Buffer.from(await vscode.workspace.fs.readFile(document.uri));
          const output = await prepareDdsPreview(bytes, resolvedCache.fsPath, context.asAbsolutePath('./external'), cancellation);
          if (!disposed && current === generation) {
            await panel.webview.postMessage({ type: 'image', src: panel.webview.asWebviewUri(vscode.Uri.file(output)).toString() });
          }
        } catch (error: any) {
          if (!disposed && current === generation) { await panel.webview.postMessage({ type: 'error', message: error.message }); }
        }
      };
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(document.uri, '..'), '*'));
      const changed = (uri: vscode.Uri) => {
        if (uri.toString() !== document.uri.toString()) { return; }
        clearTimeout(timer!); timer = setTimeout(() => { void render(); }, 150);
      };
      const subscriptions = [watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
        panel.webview.onDidReceiveMessage(message => { if (message.type === 'ready') { void render(); } })];
      panel.onDidDispose(() => {
        disposed = true; generation++; conversion?.cancel(); conversion?.dispose();
        clearTimeout(timer!); subscriptions.forEach(s => s.dispose());
      });
    }
  };
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(viewType, provider, { supportsMultipleEditorsPerDocument: true }));
}
