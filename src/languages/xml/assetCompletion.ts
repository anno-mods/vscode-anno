import * as vscode from 'vscode';
import { AssetMetadata, FieldDefinition, getAssetMetadata } from '../../data/assetMetadata';
import { SymbolRegistry } from '../../data/symbols';
import { getForDocument } from '../../editor/modContext';
import { resolveAssetContext, AssetContext } from './assetContext';
import { acceptsReference, allowedTemplateNames, childFields, choicesForField, fieldAtPath, fieldsAtPath, isReference, isRepeatable } from './assetRules';

function currentField(metadata: AssetMetadata, context: AssetContext): FieldDefinition | undefined {
  if (!context.propertyName) {
    return context.node?.name === 'BaseAssetGUID' && context.node.parent?.name === 'Asset'
      ? { name: 'BaseAssetGUID', dataType: 'Asset', children: [] } : undefined;
  }
  const field = fieldAtPath(metadata, context.propertyName, context.fieldPath);
  if (field?.variableType && context.node?.name === 'Value') {
    const owner = fieldAtPath(metadata, context.propertyName, context.fieldPath.slice(0, -1));
    const isVariable = context.node.parent?.children.find(child => child.name === 'IsVariable')?.text.trim()
      ?? (owner ? childFields(metadata, owner).find(child => child.name === 'IsVariable')?.defaultValue : undefined);
    const literalTypes = new Map([['Asset', 'Asset'], ['Int', 'Integer'], ['Float', 'Float'], ['Bool', 'Boolean'], ['Boolean', 'Boolean'], ['UiText', 'Text']]);
    return isVariable === '1' ? { ...field, dataType: 'String', neededProperty: undefined, allowedTemplates: undefined }
      : { ...field, dataType: literalTypes.get(field.variableType) ?? 'String' };
  }
  return field;
}

export async function ownsCompletion(document: vscode.TextDocument, position: vscode.Position): Promise<boolean> {
  const context = resolveAssetContext(document, document.offsetAt(position));
  if (context.kind === 'none' || context.kind === 'attribute' || context.attributeName || (context.propertyName === 'Standard' && context.fieldPath.join('/') === 'GUID')) { return false; }
  const metadata = await getAssetMetadata(document).catch(() => undefined);
  return !!metadata && (context.node?.name === 'Template' || !!currentField(metadata, context)
    || (!!context.propertyName && metadata.properties.has(context.propertyName)) || ['Values', 'Asset'].includes(context.containerName ?? ''));
}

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

function valueItem(label: string, range: vscode.Range, field?: FieldDefinition): vscode.CompletionItem {
  const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Value);
  item.insertText = label;
  item.range = range;
  if (field) { item.documentation = documentation(field); }
  return item;
}

export async function provideAssetCompletionItems(document: vscode.TextDocument, position: vscode.Position,
  token?: vscode.CancellationToken): Promise<vscode.CompletionItem[]> {
  const context = resolveAssetContext(document, document.offsetAt(position));
  if (context.kind === 'none' || (context.propertyName === 'Standard' && context.fieldPath.join('/') === 'GUID' && context.kind === 'value')) { return []; }
  const metadata = await getAssetMetadata(document).catch(() => undefined);
  if (!metadata || token?.isCancellationRequested) { return []; }
  const source = document.getText();
  let range = context.kind === 'value' || context.kind === 'attribute'
    ? completionRange(document, position, context.replaceStart, context.replaceEnd)
    : new vscode.Range(document.positionAt(context.replaceStart), document.positionAt(context.replaceEnd));
  const field = currentField(metadata, context);
  if (context.kind === 'attribute') {
    const inValue = ['\"', "'"].includes(source[context.replaceStart - 1]);
    if (!inValue) { return []; }
    if (context.attributeName === 'Template') { return [...metadata.templates.keys()].map(name => valueItem(name, range)); }
    if (context.attributeName === 'Property') { return [...metadata.properties.keys()].map(name => valueItem(name, range)); }
    return [];
  }
  if (context.kind === 'value' && context.node?.name === 'Template') {
    const names = field ? allowedTemplateNames(metadata, field) : [...metadata.templates.keys()];
    return names.map(name => valueItem(name, range));
  }
  if (context.attributeName) { return []; }
  const structuralField = field && (childFields(metadata, field).length > 0 || ['Vector', 'Array', 'Struct', 'AutoCreateAsset'].includes(field.dataType));
  if (context.kind === 'value' && !structuralField) {
    if (!field) { return []; }
    let choices = choicesForField(metadata, field);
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
    const items = choices.map(choice => valueItem(choice, range, field));
    if (isReference(field)) {
      const version = getForDocument(document).version;
      for (const symbol of SymbolRegistry.all(version, document.fileName).values()) {
        const templateName = symbol.template ?? SymbolRegistry.resolve(symbol.guid, version, document.fileName)?.template;
        const compatible = !(field.allowedTemplates?.length || field.neededProperty) || !!templateName && acceptsReference(metadata, field, templateName);
        const item = valueItem(symbol.guid, range, field);
        item.label = { label: symbol.english || symbol.name || symbol.guid, description: `${symbol.guid}${templateName ? ` (${templateName})` : ''}` };
        item.filterText = `${symbol.guid} ${symbol.english ?? ''} ${symbol.name ?? ''}`;
        item.sortText = `${compatible ? '0' : '1'}${symbol.english || symbol.name || symbol.guid}`;
        if (!compatible) { item.detail = 'Other asset (may be a pool or indirect reference)'; }
        items.push(item);
      }
    }
    if (!items.length) {
      const existing = source.slice(document.offsetAt(range.start), document.offsetAt(range.end));
      const fallback = field.defaultValue ?? existing.trim();
      const item = valueItem(fallback || ' ', range, field);
      item.label = { label: fallback || field.dataType, description: field.description ?? `Enter ${field.dataType}` };
      item.insertText = fallback;
      items.push(item);
    }
    return items;
  }

  let fields: FieldDefinition[] | undefined;
  if (context.propertyName) {
    fields = fieldsAtPath(metadata, context.propertyName, context.fieldPath);
  } else if (context.containerName === 'Values') {
    const names = context.templateNames.length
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
    item.detail = context.uncertain ? `${candidate.dataType} (context inferred)` : candidate.dataType;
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

export function activate(context: vscode.ExtensionContext) {
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider(
    { language: 'anno-xml', scheme: 'file' }, { provideCompletionItems: provideAssetCompletionItems }, '<', '>', ';'));
}
