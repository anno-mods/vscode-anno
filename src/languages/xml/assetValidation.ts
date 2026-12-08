import * as vscode from 'vscode';
import * as path from 'path';
import * as editor from '../../editor';
import * as logger from '../../utils/logger';
import { AssetMetadata, getAssetMetadata, getAssetMetadataUnavailableReason, onDidChangeMetadata } from '../../data/assetMetadata';
import { getForDocument } from '../../editor/modContext';
import { GameVersion } from '../../anno';
import { gameSettingsId } from '../../anno/gameVersion';
import { isAnnoXml } from '../../editor/formats';
import { SymbolRegistry } from '../../data/symbols';
import { resolveSelectorContexts } from './selectorPaths';
import type { AssetContext } from './assetContext';
import { parseXml, contextForNode, isAssetNode, globalWarningOffsets, XmlNode, XmlTree } from './assetContext';
import { childFields, childrenAreComplete, fieldAtPath, fieldsAtPath, isKnownScalar, isRepeatable, resolvedFieldForContext, valueProblem } from './assetRules';

export interface AssetProblem {
  start: number;
  end: number;
  message: string;
  code: string;
  warning?: boolean;
}

/** Shared semantic checks for diagnostics and fixture tests. No required-field rules: patches are partial. */
export function collectAssetProblems(document: vscode.TextDocument, metadata: AssetMetadata | undefined,
  tree: XmlTree = parseXml(document.getText()), unavailableReason?: string): AssetProblem[] {
  const problems: AssetProblem[] = tree.problems.map(problem => ({ ...problem, code: 'xml-syntax' }));
  const source = document.getText();
  const documentRange = globalWarningOffsets(source, tree);
  if (!metadata) {
    problems.push({ ...documentRange, code: 'asset-metadata-unavailable', warning: true,
      message: `Template validation unavailable. ${unavailableReason ?? 'Game template metadata could not be loaded. Check the Anno game path and installed tools.'} XML syntax is still checked.` });
    return problems;
  }
  if (metadata.unresolvedDependencies?.length) {
    for (const dependency of metadata.unresolvedDependencies) {
      problems.push({ ...documentRange, code: 'asset-unresolved-dependency', warning: true,
        message: `Unresolved \`${dependency}\` dependency.` });
    }
  } else if (metadata.templatesUncertain) {
    problems.push({ ...documentRange, code: 'asset-template-context-uncertain', warning: true,
      message: 'Could not evaluate mod templates. Check saved files, includes and tools.' });
  }
  const add = (node: XmlNode, message: string, code: string, warning = false, value = false) => {
    const start = value ? node.openEnd : node.nameStart;
    const end = value ? node.closeStart ?? node.end : node.nameStart + node.name.length;
    problems.push({ start, end: Math.max(start + 1, end), message, code, warning });
  };
  const visit = (node: XmlNode) => {
    // Substitutions are resolved by the loader; their parent still validates any
    // literal siblings. ModOp is an instruction whose payload has its own context.
    if (node.name === 'ModValue' || node.name === 'ModOpContent') { return; }
    if (node.name === 'ModOp') { node.children.forEach(visit); return; }
    const context = contextForNode(document, node, tree, { source });
    if (context.selectorPath) {
      const resolved = resolveSelectorContexts(metadata, context);
      if (resolved.complete && resolved.contexts.length) {
        const alternatives = resolved.contexts.map(candidate => {
          const before = problems.length;
          check(node, candidate);
          return problems.splice(before);
        });
        for (const problem of alternatives[0]) {
          if (alternatives.every(items => items.some(other => other.code === problem.code && other.start === problem.start))) { problems.push(problem); }
        }
      }
    } else { check(node, context); }
    node.children.forEach(visit);
  };
  const check = (node: XmlNode, context: AssetContext) => {
    const resolvedField = resolvedFieldForContext(metadata, context);
    const knownProperty = !!context.propertyName && !context.fieldPath.length && metadata.properties.has(context.propertyName);
    // These serialized values can retain a legacy scalar alongside structured
    // children (117 Variable in particular); their mixed text is intentional.
    const permitsMixedValue = resolvedField && ['Variable', 'FloatOrPercental', 'Upgrade', 'Color', 'Time'].includes(resolvedField.dataType);
    const structuralField = resolvedField && !permitsMixedValue && (['Struct', 'Vector', 'Array', 'AutoCreateAsset', 'Matrix'].includes(resolvedField.dataType)
      || resolvedField.dataType !== 'Unknown' && childFields(metadata, resolvedField).length > 0);
    const assetContainer = isAssetNode(node) || node.name === 'Values' && (node.parent && isAssetNode(node.parent) || !!context.propertyName);
    if (!context.pathUncertain && node.text.trim() && (knownProperty || structuralField || assetContainer)) {
      add(node, `${node.name} expects child elements, not text.`, 'asset-container-text', false, true);
    }
    if (node.parent && isAssetNode(node.parent) && !['Template', 'BaseAssetGUID', 'Values'].includes(node.name)) {
      add(node, `Unknown Asset header element: ${node.name}.`, 'asset-unknown-header');
    }
    if (node.parent && isAssetNode(node.parent) && ['Template', 'BaseAssetGUID'].includes(node.name)
      && node.children.some(child => child.name !== 'ModValue' && child.name !== 'ModOpContent')) {
      add(node, `${node.name} expects a text value, not child elements.`, 'asset-scalar-children');
    }
    if (node.name === 'Template' && node.parent && isAssetNode(node.parent) && node.children.length === 0 && node.closeStart !== undefined) {
      const name = node.text.trim();
      if (name && !metadata.templates.has(name) && !metadata.templatesUncertain) { add(node, `Unknown asset template: ${name}.`, 'asset-unknown-template', false, true); }
    }
    if (node.parent?.name === 'Values' && node.parent.parent?.name !== 'Asset' && context.propertyName) {
      const name = node.parent.parent?.children.find(child => child.name === 'Template')?.text.trim();
      const template = metadata.templates.get(name ?? '');
      if (template && !metadata.templatesUncertain && metadata.properties.has(node.name)
        && !metadata.properties.get(node.name)?.modded && !template.properties.includes(node.name)) {
        add(node, `Property ${node.name} is not listed in template ${name}. Adding properties is allowed, but unusual.`, 'asset-extra-property', true);
      }
    }
    if ((node.parent?.name === 'Values' && node.parent.parent?.name === 'Asset')
      || (context.propertyName === node.name && context.fieldPath.length === 0)) {
      if (!metadata.properties.has(node.name)) {
        add(node, `Unknown asset property: ${node.name}.`, 'asset-unknown-property');
      } else if (!metadata.properties.get(node.name)?.modded && !metadata.templatesUncertain && context.templateNames.length && context.templateNames.every(name => {
        const template = metadata.templates.get(name);
        return !!template && !template.properties.includes(node.name);
      })) {
        add(node, `Property ${node.name} is not listed in template ${context.templateNames.join(', ')}. Adding properties is allowed, but unusual.`, 'asset-extra-property', true);
      }
    }
    if (context.propertyName && context.fieldPath.length) {
      const field = resolvedField;
      if (!field && !context.pathUncertain) {
        const parentPath = context.fieldPath.slice(0, -1);
        const siblings = fieldsAtPath(metadata, context.propertyName, parentPath);
        const parentField = fieldAtPath(metadata, context.propertyName, parentPath);
        if ((!parentField || childrenAreComplete(parentField)) && siblings && !siblings.some(candidate => candidate.name === node.name)) {
          add(node, `Unknown field ${node.name} in ${[context.propertyName, ...parentPath].join('/')}.`, 'asset-unknown-field');
        }
      } else if (field) {
        const children = childFields(metadata, field);
        const container = ['Struct', 'Vector', 'Array', 'AutoCreateAsset'].includes(field.dataType) || children.length > 0;
        if (!container && isKnownScalar(field) && node.children.some(child => child.name !== 'ModValue' && child.name !== 'ModOpContent') && !context.pathUncertain) {
          add(node, `Field ${node.name} expects a ${field.dataType} value, not child elements.`, 'asset-scalar-children');
        }
        if (!container && !node.children.length && node.closeStart !== undefined && !context.pathUncertain) {
          const problem = valueProblem(metadata, field, node.text);
          if (problem) { add(node, `${node.name}: ${problem}`, 'asset-invalid-value', false, true); }
        }
        if (!context.pathUncertain) {
          const seen = new Set<string>();
          for (const child of node.children) {
            if (seen.has(child.name) && children.some(candidate => candidate.name === child.name) && !isRepeatable(field, child.name)) {
              add(child, `Field ${child.name} occurs more than once.`, 'asset-duplicate-field');
            }
            seen.add(child.name);
          }
        }
      }
    } else if (context.propertyName && !context.fieldPath.length && metadata.properties.has(context.propertyName)) {
      const fields = metadata.properties.get(context.propertyName)!.fields;
      const seen = new Set<string>();
      for (const child of node.children) {
        if (seen.has(child.name) && fields.some(field => field.name === child.name)) {
          add(child, `Field ${child.name} occurs more than once.`, 'asset-duplicate-field');
        }
        seen.add(child.name);
      }
    }
  };
  tree.roots.forEach(visit);
  // Parser recovery and semantic checks may point at the same node; never publish duplicate diagnostics.
  return problems.filter((problem, index) => problems.findIndex(other => other.start === problem.start && other.code === problem.code
    && (problem.code !== 'asset-unresolved-dependency' || other.message === problem.message)) === index)
    .map(problem => ({ ...problem, start: Math.min(source.length, problem.start), end: Math.min(source.length, problem.end) }));
}

export function activate(context: vscode.ExtensionContext) {
  const collection = vscode.languages.createDiagnosticCollection('anno-assets');
  const timers = new Map<string, NodeJS.Timeout>();
  const revisions = new Map<string, number>();
  const inflight = new Map<string, { revision: number; source: string | undefined }>();
  let disposed = false;
  const eligible = (document: vscode.TextDocument) => document.uri.scheme === 'file' && isAnnoXml(document)
    && getForDocument(document).version !== GameVersion.Auto;
  const sourceKey = (document: vscode.TextDocument) => {
    const version = getForDocument(document).version;
    const gamePath = editor.getGamePath({ version, filePath: document.uri.fsPath, uri: document.uri })?.trim();
    return gamePath ? JSON.stringify([version, path.resolve(gamePath)]) : undefined;
  };
  const clear = (uri: vscode.Uri) => {
    const key = uri.toString();
    clearTimeout(timers.get(key)!);
    timers.delete(key);
    revisions.set(key, (revisions.get(key) ?? 0) + 1);
    collection.delete(uri);
  };
  const refresh = async (document: vscode.TextDocument) => {
    if (disposed || document.isClosed || !eligible(document)) { clear(document.uri); return; }
    const key = document.uri.toString();
    const revision = (revisions.get(key) ?? 0) + 1;
    revisions.set(key, revision);
    const version = document.version;
    const source = sourceKey(document);
    inflight.set(key, { revision, source });
    try {
      const publish = (problems: AssetProblem[]) => {
        collection.set(document.uri, problems.map(problem => {
          const diagnostic = new vscode.Diagnostic(new vscode.Range(document.positionAt(problem.start), document.positionAt(problem.end)),
            problem.message, problem.warning ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
          diagnostic.source = 'anno'; diagnostic.code = problem.code;
          return diagnostic;
        }));
      };
      if (!editor.getGamePath({ version: getForDocument(document).version, uri: document.uri, filePath: document.fileName })?.trim()) {
        const code = `anno.${gameSettingsId(getForDocument(document).version)}.gamePath`;
        const text = document.getText(), tree = parseXml(text);
        const problems = document.languageId === 'anno-xml'
          ? collectAssetProblems(document, undefined, tree).filter(problem => problem.code !== 'asset-metadata-unavailable') : [];
        publish([...problems, { ...globalWarningOffsets(text, tree), code, warning: true,
          message: `Path \`${code}\` is not configured. Please check your settings.` }]);
        return;
      }
      // Plain XML receives setup guidance; semantic template checks belong to Anno ModOps XML.
      if (document.languageId !== 'anno-xml') { collection.set(document.uri, []); return; }
      let metadata: AssetMetadata | undefined;
      try {
        [metadata] = await Promise.all([getAssetMetadata(document), SymbolRegistry.ensureLoaded(getForDocument(document).version, document.fileName)]);
      }
      catch (error) { logger.warn(`Cannot load asset metadata for ${document.fileName}: ${error}`); }
      if (disposed || document.isClosed || document.version !== version || revisions.get(key) !== revision || sourceKey(document) !== source) { return; }
      let problems: AssetProblem[];
      try { problems = collectAssetProblems(document, metadata, undefined, metadata ? undefined : getAssetMetadataUnavailableReason(document)); }
      catch (error) {
        logger.warn(`Cannot validate asset metadata for ${document.fileName}: ${error}`);
        problems = collectAssetProblems(document, undefined);
      }
      publish(problems);
    } finally {
      if (inflight.get(key)?.revision === revision) { inflight.delete(key); }
    }
  };
  const schedule = (document: vscode.TextDocument) => {
    const key = document.uri.toString();
    clearTimeout(timers.get(key)!);
    timers.delete(key);
    revisions.set(key, (revisions.get(key) ?? 0) + 1);
    if (disposed || document.isClosed || !eligible(document)) { clear(document.uri); return; }
    if (!sourceKey(document)?.trim()) {
      void refresh(document).catch(error => logger.warn(`Cannot analyze ${document.fileName}: ${error}`));
      return;
    }
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      void refresh(document).catch(error => logger.warn(`Cannot analyze ${document.fileName}: ${error}`));
    }, 160));
  };
  const invalidate = (document: vscode.TextDocument) => { clear(document.uri); schedule(document); };
  context.subscriptions.push(collection,
    onDidChangeMetadata(sourceDocument => {
      const source = sourceKey(sourceDocument);
      if (!source || disposed) { return; }
      for (const document of vscode.workspace.textDocuments) {
        if (!eligible(document) || sourceKey(document) !== source) { continue; }
        // A load emits before its promise resolves; that caller already receives the new registry.
        if (inflight.get(document.uri.toString())?.source === source) { continue; }
        invalidate(document);
      }
    }),
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument(event => schedule(event.document)),
    vscode.workspace.onDidCloseTextDocument(document => clear(document.uri)),
    vscode.workspace.onDidDeleteFiles(event => event.files.forEach(clear)),
    vscode.workspace.onDidRenameFiles(event => { event.files.forEach(file => clear(file.oldUri)); vscode.workspace.textDocuments.forEach(invalidate); }),
    vscode.workspace.onDidSaveTextDocument(document => {
      if (/modinfo\.jsonc?$/.test(document.fileName)) { vscode.workspace.textDocuments.forEach(invalidate); }
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (['anno.2070.gamePath', 'anno.2070.modsFolder', 'anno.1800.gamePath', 'anno.1800.modsFolder', 'anno.rdaFolder', 'anno.117.gamePath', 'anno.modsFolder', 'anno.117.modsFolder'].some(setting => event.affectsConfiguration(setting))) {
        vscode.workspace.textDocuments.forEach(invalidate);
      }
    }),
    { dispose() { disposed = true; timers.forEach(timer => clearTimeout(timer)); timers.clear(); inflight.clear(); } });
  vscode.workspace.textDocuments.forEach(schedule);
}
