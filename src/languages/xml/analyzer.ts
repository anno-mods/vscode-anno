import * as vscode from "vscode";
import * as path from 'path';
import { performance } from 'perf_hooks';
import * as logger from '../../utils/logger';
import { ModRegistry } from '../../data/modRegistry';
import * as editor from '../../editor';

import * as decorations from './decorations';
import * as diagnostics from './diagnostics';
import * as life from './diagnostics/life';
import * as xml from '../../anno/xml';
import { findModRoot, GameVersion, isModinfoFile } from '../../anno';
import { getForDocument } from '../../editor/modContext';
import * as editorFormats from '../../editor/formats';

export interface StaticAnalysis {
  version: number;
  document: vscode.TextDocument;
  gameVersion: GameVersion;
  assets: xml.AssetsDocument | undefined;
}

export interface Analysis {
  version: number;
  document: vscode.TextDocument;
}

export class Analyzer<ResultType extends Analysis> {
  private cache = new Map<string, ResultType>();
  private inflight = new Map<string, Promise<ResultType>>();
  private timers = new Map<string, NodeJS.Timeout>();
  private readonly onAnalyzedEmitter = new vscode.EventEmitter<ResultType>();
  readonly onAnalyzed = this.onAnalyzedEmitter.event;

  readonly onScan: (doc: vscode.TextDocument) => ResultType;
  readonly onClear: (uri: vscode.Uri) => undefined;

  constructor(private debounceMs = 120,
    onScan: (doc: vscode.TextDocument, cached?: ResultType) => ResultType,
    onClear: (uri: vscode.Uri) => undefined) {
      this.onScan = onScan;
      this.onClear = onClear;
    }

  schedule(doc: vscode.TextDocument) {
    const key = doc.uri.toString();
    clearTimeout(this.timers.get(key)!);
    const t = setTimeout(() => this.ensure(doc), this.debounceMs);
    this.timers.set(key, t);
  }

  async ensure(doc: vscode.TextDocument): Promise<ResultType> {
    const key = doc.uri.toString();

    const cached = this.cache.get(key);
    if (cached && cached.version === doc.version) {
      return cached;
    }

    const running = this.inflight.get(key);
    if (running) return running;

    const promise = (async () => {
      try {
        const result = await this.parse(doc);
        if (result && result.version === doc.version) {
          this.cache.set(key, result);
          this.onAnalyzedEmitter.fire(result);
        }
        return result;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, promise);
    return promise;
  }

  cancel(uri: vscode.Uri) {
    const key = uri.toString();
    clearTimeout(this.timers.get(key)!);
    this.inflight.delete(key);
  }

  clear(uri: vscode.Uri) {
    this.cancel(uri);
    this.cache.delete(uri.toString());
    this.onClear(uri);
  }

  private async parse(doc: vscode.TextDocument): Promise<ResultType> {
    return this.onScan(doc);
  }
}

export var staticAnalyzer: Analyzer<StaticAnalysis>;

export function activate(context: vscode.ExtensionContext) {
  var activeEditor = vscode.window.activeTextEditor;
  const updatePatchContext = () => {
    void vscode.commands.executeCommand('setContext', 'anno-modding-tools.openPatchFile',
      !!activeEditor && editorFormats.isPatchXml(activeEditor.document));
  };

  staticAnalyzer = new Analyzer<StaticAnalysis>(100,
    (document: vscode.TextDocument) => {
      const gameVersion = getForDocument(document).version;
      return {
        version: document.version,
        document,
        gameVersion,
        assets: xml.AssetsDocument.from(document.getText(), gameVersion, document.uri.fsPath, false)
       };
    },
    (uri: vscode.Uri) => { diagnostics.clear(uri); }
  );
  staticAnalyzer.onAnalyzed((result: StaticAnalysis) => {
    if (vscode.window.activeTextEditor?.document === result.document) {
      decorations.refresh(vscode.window.activeTextEditor);
    }
    void Promise.resolve(diagnostics.refresh(context, result)).catch(error => logger.warn(`Cannot update static diagnostics: ${error}`));
  });

  const dynamicAnalyzer = new Analyzer<Analysis>(1000,
    (document: vscode.TextDocument) => { return { version: document.version, document } },
    (uri: vscode.Uri) => { life.clear(uri); });
  const allowLiveValidation = (document: vscode.TextDocument) =>
    editorFormats.isPatchXml(document) && editorFormats.allowLiveValidation(document);
  let firstLiveValidation = true;
  const scheduledAt = new WeakMap<vscode.TextDocument, number>();
  const liveRevisions = new WeakMap<vscode.TextDocument, number>();
  dynamicAnalyzer.onAnalyzed((result: Analysis) => {
    void (async () => {
      const version = result.version, revision = liveRevisions.get(result.document);
      const game = getForDocument(result.document).version;
      await ModRegistry.useAsync(editor.getModsFolder({ filePath: result.document.uri.fsPath, version: game }));
      if (result.document.isClosed || result.document.version !== version || liveRevisions.get(result.document) !== revision) { return; }
      // Settings may have changed while this analysis was queued.
      if (allowLiveValidation(result.document)) {
        if (firstLiveValidation) {
          firstLiveValidation = false;
          logger.log(`[startup] First live validation started ${Math.round(performance.now() - (scheduledAt.get(result.document) ?? performance.now()))}ms after scheduling (1000ms debounce).`);
        }
        life.refresh(context, result.document);
      }
      else {
        dynamicAnalyzer.clear(result.document.uri);
      }
    })().catch(error => logger.warn(`Cannot update live diagnostics: ${error}`));
  });

  const scheduleLiveValidation = (document: vscode.TextDocument) => {
    liveRevisions.set(document, (liveRevisions.get(document) ?? 0) + 1);
    // Includes, dependencies and settings can change without changing this document.
    dynamicAnalyzer.clear(document.uri);
    if (allowLiveValidation(document)) {
      scheduledAt.set(document, performance.now());
      dynamicAnalyzer.schedule(document);
    }
  };

  updatePatchContext();
  if (activeEditor) {
    staticAnalyzer.ensure(activeEditor.document);
    scheduleLiveValidation(activeEditor.document);
  }

  vscode.window.onDidChangeActiveTextEditor(editor => {
    activeEditor = editor;
    updatePatchContext();
    if (editor) {
      // Decorations belong to an editor, even when its document analysis is cached.
      decorations.refresh(editor);
    }
    if (editor && editorFormats.isPatchXml(editor.document)) {
      staticAnalyzer.ensure(editor.document);
      scheduleLiveValidation(editor.document);
    }
  }, null, context.subscriptions);

  vscode.workspace.onDidChangeTextDocument(async (event) => {
    if (activeEditor?.document === event.document) {
      updatePatchContext();
    }
    if (editorFormats.isPatchXml(event.document)) {
      staticAnalyzer.schedule(event.document);
      dynamicAnalyzer.clear(event.document.uri);
    }
    else {
      staticAnalyzer.clear(event.document.uri);
      dynamicAnalyzer.clear(event.document.uri);
    }
  }, null, context.subscriptions);

  vscode.workspace.onDidSaveTextDocument(async (event) => {
    if (event.uri.scheme === 'file' && isModinfoFile(event.fileName)) {
      const modRoot = path.dirname(event.fileName);
      for (const document of vscode.workspace.textDocuments) {
        if (document.uri.scheme === 'file' && path.relative(modRoot, findModRoot(document.uri.fsPath)) === '') {
          staticAnalyzer.clear(document.uri);
          dynamicAnalyzer.clear(document.uri);
          if (editorFormats.isPatchXml(document)) {
            staticAnalyzer.schedule(document);
            if (activeEditor?.document === document) {
              scheduleLiveValidation(document);
            }
          }
        }
      }
      return;
    }
    if (activeEditor?.document.uri === event.uri && editorFormats.isPatchXml(activeEditor?.document)) {
      staticAnalyzer.ensure(activeEditor.document);
      scheduleLiveValidation(activeEditor.document);
    }
  }, null, context.subscriptions);

  vscode.workspace.onDidChangeConfiguration(event => {
    const affectsLiveValidation = (document: vscode.TextDocument) => [
      'anno.liveModopAnalysis', 'anno.rdaFolder', 'anno.modsFolder',
      'anno.117.gamePath', 'anno.117.modsFolder'
    ].some(setting => event.affectsConfiguration(setting, document.uri));
    for (const document of vscode.workspace.textDocuments) {
      if (affectsLiveValidation(document)) {
        dynamicAnalyzer.clear(document.uri);
      }
    }
    if (activeEditor && affectsLiveValidation(activeEditor.document)) {
      scheduleLiveValidation(activeEditor.document);
    }
  }, null, context.subscriptions);

  vscode.workspace.onDidRenameFiles(async (event) => {
    for (const { oldUri, newUri } of event.files) {
      staticAnalyzer.clear(oldUri);
      dynamicAnalyzer.clear(oldUri);
    }
  }, null, context.subscriptions);

  vscode.workspace.onDidDeleteFiles(async (event) => {
    for (const uri of event.files) {
      staticAnalyzer.clear(uri);
      dynamicAnalyzer.clear(uri);
    }
  }, null, context.subscriptions);

  vscode.workspace.onDidCloseTextDocument(async (event) => {
    staticAnalyzer.clear(event.uri);
      dynamicAnalyzer.clear(event.uri);
  }, null, context.subscriptions);
}
