import * as vscode from 'vscode';
import { AssetMetadata, FieldDefinition, getAssetMetadata } from '../../data/assetMetadata';
import { SymbolRegistry } from '../../data/symbols';
import { getReferenceCandidates } from '../../data/referenceIndex';
import { referenceFieldForContext } from './referenceFields';
import { createSearchAllCompletionItem, registerSearchAllAssets } from './searchAllAssets';
import { getForDocument } from '../../editor/modContext';
import * as editor from '../../editor';
import { resolveSelectorContexts } from './selectorPaths';
import type { AssetContext } from './assetContext';
import { resolveAssetContext, contextForNode, parseXml, XmlNode } from './assetContext';
import { allowedTemplateNames, childFields, choicesForField, fieldAtPath, fieldsAtPath, isRepeatable, resolvedFieldForContext } from './assetRules';

/** VS Code requires replacement ranges to stay on one line and contain the cursor. */
export function completionRange(document: vscode.TextDocument, position: vscode.Position, start: number, end: number): vscode.Range {
  const source = document.getText();
  const cursor = document.offsetAt(position);
  const lineStart = cursor === 0 ? 0 : source.lastIndexOf('\n', cursor - 1) + 1;
  const newline = source.indexOf('\n', cursor);
  let lineEnd = newline < 0 ? source.length : newline;
  if (lineEnd > lineStart && source[lineEnd - 1] === '\r') { lineEnd--; }
  let begin = Math.min(cursor, Math.max(lineStart, start));
  let finish = Math.max(cursor, Math.min(lineEnd, end));
  // Keep indentation and trailing spaces when completing an empty or padded value.
  while (begin < cursor && /[ \t]/.test(source[begin])) { begin++; }
  while (finish > cursor && /[ \t]/.test(source[finish - 1])) { finish--; }
  return new vscode.Range(document.positionAt(begin), document.positionAt(finish));
}

function documentation(field: FieldDefinition): vscode.MarkdownString {
  const lines = [field.description, `Type: \`${field.dataType}\``, field.defaultValue !== undefined ? `Default: \`${field.defaultValue}\`` : undefined,
    field.min !== undefined ? `Minimum: ${field.min}` : undefined, field.max !== undefined ? `Maximum: ${field.max}` : undefined].filter(Boolean);
  return new vscode.MarkdownString(lines.join('\n\n'));
}

function valueItem(label: string, range: vscode.Range, contents?: vscode.MarkdownString): vscode.CompletionItem {
  const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Value);
  item.insertText = label;
  item.range = range;
  if (contents) { item.documentation = contents; }
  return item;
}

function documentSourceKey(document: vscode.TextDocument): string {
  const version = getForDocument(document).version;
  return JSON.stringify([version, editor.getGamePath({ version, filePath: document.fileName, uri: document.uri })]);
}

export async function provideAssetCompletionItems(document: vscode.TextDocument, position: vscode.Position,
  token?: vscode.CancellationToken): Promise<vscode.CompletionItem[]> {
  const initial = resolveAssetContext(document, document.offsetAt(position));
  if (initial.kind === 'none' || (initial.propertyName === 'Standard' && initial.fieldPath.join('/') === 'GUID' && initial.kind === 'value')) { return []; }
  const version = document.version;
  const game = getForDocument(document).version;
  const source = documentSourceKey(document);
  const [metadata] = await Promise.all([getAssetMetadata(document).catch(() => undefined),
    SymbolRegistry.ensureLoaded(game, document.fileName, token)]);
  if (!metadata || token?.isCancellationRequested || document.isClosed || document.version !== version || documentSourceKey(document) !== source) { return []; }
  // A cold load can supply the owning template of GUID/base-asset selectors.
  const context = resolveAssetContext(document, document.offsetAt(position), initial.tree);
  if (context.selectorPath) {
    const resolved = resolveSelectorContexts(metadata, context);
    if (!resolved.complete || !resolved.contexts.length) { return []; }
    const references = resolved.contexts.map(candidate => referenceFieldForContext(metadata, candidate));
    const allowReferences = references.every(Boolean);
    const definitions = resolved.contexts.map(candidate => resolvedFieldForContext(metadata, candidate));
    const allowChoices = definitions.every(field => !!field && choicesForField(metadata, field).length > 0);
    const items = (await Promise.all(resolved.contexts.map((candidate, index) => completionForContext(document, position, metadata, candidate, token, allowReferences && index === 0, allowChoices, allowReferences ? references as FieldDefinition[] : undefined)))).flat();
    const unique = new Map<string, vscode.CompletionItem>();
    for (const item of items) {
      const label = typeof item.label === 'string' ? item.label : item.label.label;
      const key = typeof item.insertText === 'string' && /^[+-]?\d+$/.test(item.insertText) ? `guid:${item.insertText}` : `label:${label}`;
      if (!unique.has(key)) { unique.set(key, item); }
    }
    return [...unique.values()];
  }
  return completionForContext(document, position, metadata, context, token);
}

async function completionForContext(document: vscode.TextDocument, position: vscode.Position, metadata: AssetMetadata,
  context: AssetContext, token?: vscode.CancellationToken, allowReferences = true, allowChoices = true, referenceAlternatives?: FieldDefinition[]): Promise<vscode.CompletionItem[]> {
  const source = document.getText();
  let range = context.kind === 'value' || context.kind === 'attribute'
    ? completionRange(document, position, context.replaceStart, context.replaceEnd)
    : new vscode.Range(document.positionAt(context.replaceStart), document.positionAt(context.replaceEnd));
  const field = resolvedFieldForContext(metadata, context);
  if (context.kind === 'attribute') {
    const inValue = ['\"', "'"].includes(source[context.replaceStart - 1]);
    if (!inValue) { return []; }
    if (context.attributeName === 'Template') { return [...metadata.templates.keys()].map(name => valueItem(name, range)); }
    if (context.attributeName === 'Property') { return [...metadata.properties.keys()].map(name => valueItem(name, range)); }
    return [];
  }
  if (context.kind === 'value' && context.node?.name === 'Template') {
    const names = field ? allowedTemplateNames(metadata, field) : [...metadata.templates.keys()];
    const items = names.map(name => valueItem(name, range));
    // Vanilla nominal lists cannot anticipate templates introduced by mods.
    // Keep their known definitions available, while labelling the uncertainty.
    if (field?.allowedTemplates?.length) {
      const needed = field.neededProperty?.split(';').map(name => name.trim()).filter(Boolean) ?? [];
      for (const template of metadata.templates.values()) {
        if (!template.modded || names.includes(template.name) || needed.length && !needed.some(property => template.properties.includes(property))) { continue; }
        const item = valueItem(template.name, range);
        item.detail = 'Mod-template compatibility cannot be proven for this restriction';
        items.push(item);
      }
    }
    return items;
  }
  if (context.attributeName) { return []; }
  const structuralField = field && (childFields(metadata, field).length > 0 || ['Vector', 'Array', 'Struct', 'AutoCreateAsset'].includes(field.dataType));
  if (context.kind === 'value' && !structuralField) {
    if (!field) { return []; }
    let choices = allowChoices ? choicesForField(metadata, field) : [];
    if (field.dataType === 'Flags') {
      const valueStart = context.replaceStart;
      const prefix = source.slice(valueStart, document.offsetAt(position));
      const last = prefix.lastIndexOf(';');
      const used = new Set(prefix.slice(0, last + 1).split(';').map(part => part.trim()));
      choices = choices.filter(choice => !used.has(choice));
      const begin = valueStart + last + 1 + (prefix.slice(last + 1).match(/^\s*/)?.[0].length ?? 0);
      const suffix = source.slice(document.offsetAt(position), context.replaceEnd);
      const next = suffix.indexOf(';');
      const end = next < 0 ? context.replaceEnd : document.offsetAt(position) + next;
      range = completionRange(document, position, begin, end);
    }
    const contents = documentation(field);
    const items = choices.map(choice => valueItem(choice, range, contents));
    const reference = allowReferences ? referenceFieldForContext(metadata, context) : undefined;
    if (reference) {
      const version = getForDocument(document).version;
      const symbols = SymbolRegistry.all(version, document.fileName);
      const templateNames = new Map<string, string | undefined>();
      const templateOf = (guid: string, visited = new Set<string>()): string | undefined => {
        if (templateNames.has(guid)) { return templateNames.get(guid); }
        if (visited.has(guid)) { return undefined; }
        visited.add(guid);
        const symbol = symbols.get(guid);
        const name = symbol?.template ?? (symbol?.baseAsset ? templateOf(symbol.baseAsset, visited) : undefined);
        templateNames.set(guid, name);
        return name;
      };
      // Union lightweight symbol references before allocating CompletionItems.
      // A wildcard may resolve dozens of equivalent schema branches.
      let candidates = getReferenceCandidates(metadata, symbols, reference);
      const alternatives = [...new Set(referenceAlternatives ?? [])];
      if (alternatives.length > 1) {
        const compatible = new Map(candidates.compatible.map(asset => [asset.guid, asset]));
        const uncertain = new Map(candidates.uncertain.map(candidate => [candidate.asset.guid, candidate]));
        for (const alternative of alternatives.slice(1)) {
          const next = getReferenceCandidates(metadata, symbols, alternative);
          next.compatible.forEach(asset => compatible.set(asset.guid, asset));
          next.uncertain.forEach(candidate => uncertain.set(candidate.asset.guid, candidate));
        }
        compatible.forEach(asset => uncertain.delete(asset.guid));
        candidates = { compatible: [...compatible.values()], uncertain: [...uncertain.values()], excludedCount: symbols.size - compatible.size - uncertain.size };
      }
      const append = (symbol: typeof candidates.compatible[number], reason?: string) => {
        if (token?.isCancellationRequested) { return; }
        const templateName = templateOf(symbol.guid);
        const item = valueItem(symbol.guid, range, contents);
        item.label = { label: symbol.english || symbol.name || symbol.guid, description: `${symbol.guid}${templateName ? ` (${templateName})` : ''}` };
        item.filterText = `${symbol.guid} ${symbol.english ?? ''} ${symbol.name ?? ''}`;
        item.sortText = `${reason ? '1' : '0'}${symbol.english || symbol.name || symbol.guid}`;
        if (reason) { item.detail = reason; }
        items.push(item);
      };
      candidates.compatible.forEach(symbol => append(symbol));
      candidates.uncertain.forEach(candidate => append(candidate.asset, candidate.reason));
      const typedGuid = source.slice(document.offsetAt(range.start), document.offsetAt(range.end)).trim();
      const exact = symbols.get(typedGuid);
      if (exact && !candidates.compatible.some(asset => asset.guid === exact.guid)
          && !candidates.uncertain.some(candidate => candidate.asset.guid === exact.guid)) {
        append(exact, 'Exact GUID outside the field’s declared suggestions.');
      }
      if (token?.isCancellationRequested) { return []; }
      if (candidates.excludedCount > 0) { items.push(createSearchAllCompletionItem(document, position, range, candidates.excludedCount)); }
    }
    return items;
  }

  let fields: FieldDefinition[] | undefined;
  let inferredProperties = false;
  if (context.propertyName) {
    fields = fieldsAtPath(metadata, context.propertyName, context.fieldPath);
  } else if (context.containerName === 'Values') {
    inferredProperties = !!metadata.templatesUncertain && context.templateNames.some(name => !metadata.templates.has(name));
    const names = context.templateNames.length && !inferredProperties
      ? [...new Set(context.templateNames.flatMap(name => metadata.templates.get(name)?.properties ?? []))]
      : [...metadata.properties.keys()];
    fields = names.map(name => ({ name, dataType: 'Property', children: metadata.properties.get(name)?.fields ?? [] }));
  } else if (context.containerName === 'Asset') {
    fields = ['Template', 'BaseAssetGUID', 'Values'].map(name => ({ name, dataType: name === 'Values' ? 'Struct' : 'String', children: [] }));
  }
  if (!fields) { return []; }
  if (context.node?.name === 'Values' && context.propertyName) {
    const owner = context.node.parent;
    const selectedTemplate = owner?.children.find(node => node.name === 'Template')?.text.trim();
    if (selectedTemplate && metadata.templates.has(selectedTemplate)) {
      const properties = metadata.templates.get(selectedTemplate)!.properties;
      fields = fields.filter(candidate => properties.includes(candidate.name));
    }
  }
  const existing = new Set(context.node?.children.filter(node => context.kind !== 'tag' || node.nameStart !== context.replaceStart).map(node => node.name));
  const parentField = context.propertyName ? fieldAtPath(metadata, context.propertyName, context.fieldPath) : undefined;
  const hasOpen = source[context.replaceStart - 1] === '<';
  // Value ranges cover whitespace in empty containers, while child insertion ranges are zero width.
  if (structuralField && context.kind === 'value') {
    range = new vscode.Range(position, position);
  }
  return fields.filter(candidate => !existing.has(candidate.name) || isRepeatable(parentField, candidate.name)).map(candidate => {
    const item = new vscode.CompletionItem(candidate.name, vscode.CompletionItemKind.Property);
    item.range = range;
    item.documentation = documentation(candidate);
    item.detail = context.uncertain || inferredProperties ? `${candidate.dataType} (context inferred)` : candidate.dataType;
    const suffix = source.slice(context.replaceEnd);
    if (context.kind === 'tag' && /^\s*(?:\/?\>|[A-Za-z_:][\w:.-]*\s*=)/.test(suffix)) {
      item.insertText = candidate.name;
    } else {
      const prefix = hasOpen ? '' : '<';
      item.insertText = new vscode.SnippetString(`${prefix}${candidate.name}>$0</${candidate.name}>`);
    }
    return item;
  });
}

/** Scalar type/default help belongs in hover, not as a completion that inserts nothing. */
export async function provideAssetHover(document: vscode.TextDocument, position: vscode.Position,
  token?: vscode.CancellationToken): Promise<vscode.Hover | undefined> {
  const version = document.version, source = documentSourceKey(document);
  const offset = document.offsetAt(position);
  const tree = parseXml(document.getText());
  if (tree.excluded.some(range => range.start <= offset && offset < range.end)) { return undefined; }
  const find = (nodes: XmlNode[]): XmlNode | undefined => {
    for (const node of nodes) {
      if (node.start <= offset && offset < node.end) { return find(node.children) ?? node; }
    }
    return undefined;
  };
  const node = find(tree.roots);
  if (!node) { return undefined; }
  const [metadata] = await Promise.all([getAssetMetadata(document).catch(() => undefined),
    SymbolRegistry.ensureLoaded(getForDocument(document).version, document.fileName, token)]);
  if (!metadata || token?.isCancellationRequested || document.isClosed || document.version !== version || documentSourceKey(document) !== source) { return undefined; }
  const context = contextForNode(document, node, tree);
  const resolved = resolveSelectorContexts(metadata, context);
  if (!resolved.complete) { return undefined; }
  const fields = resolved.contexts.map(candidate => resolvedFieldForContext(metadata, candidate));
  if (!fields.length || fields.some(field => !field)) { return undefined; }
  const descriptions = [...new Set(fields.map(field => documentation(field!).value))];
  const range = node.nameStart <= offset && offset <= node.nameStart + node.name.length
    ? new vscode.Range(document.positionAt(node.nameStart), document.positionAt(node.nameStart + node.name.length))
    : node.openEnd <= offset && offset <= (node.closeStart ?? node.end)
      ? completionRange(document, position, node.openEnd, node.closeStart ?? node.end)
      : new vscode.Range(position, position);
  return new vscode.Hover(new vscode.MarkdownString(descriptions.join('\n\n---\n\n')), range);
}

export function activate(context: vscode.ExtensionContext) {
  registerSearchAllAssets(context);
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      { language: 'anno-xml', scheme: 'file' }, { provideCompletionItems: provideAssetCompletionItems }, '<', '>', ';'),
    vscode.languages.registerHoverProvider(
      { language: 'anno-xml', scheme: 'file' }, { provideHover: provideAssetHover }));
}
