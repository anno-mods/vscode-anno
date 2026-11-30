import type * as vscode from 'vscode';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadata';
import type { AssetContext } from './assetContext';
import { resolveSelectorContexts } from './selectorPaths';
import { isReference, resolvedFieldForContext } from './assetRules';

/** Identifiers are distinct from references; only identifiers offer GUID generation. */
export function isOwnGuidContext(context: AssetContext): boolean {
  return context.propertyName === 'Standard' && context.fieldPath.join('/') === 'GUID';
}

/** Shared reference classification for completion, hover and inline annotation. */
export function referenceFieldForContext(metadata: AssetMetadata | undefined, context: AssetContext): FieldDefinition | undefined {
  if (metadata && context.selectorPath) {
    const resolved = resolveSelectorContexts(metadata, context);
    if (!resolved.complete || !resolved.contexts.length) { return undefined; }
    const fields = resolved.contexts.map(candidate => referenceFieldForContext(metadata, candidate));
    if (fields.some(field => !field)) { return undefined; }
    // Reference identity is certain; differing restrictions are handled as a
    // union by completion rather than narrowing to an arbitrary branch.
    return { name: fields[0]!.name, dataType: 'Asset', children: [] };
  }
  if (context.pathUncertain || isOwnGuidContext(context)) { return undefined; }
  if (!context.propertyName && context.node?.name === 'BaseAssetGUID' && context.node.parent?.name === 'Asset') {
    return { name: 'BaseAssetGUID', dataType: 'Asset', children: [] };
  }
  const field = metadata ? resolvedFieldForContext(metadata, context) : undefined;
  return field && isReference(field) ? field : undefined;
}

const xpathAttributes = new Set(['Path', 'Add', 'Remove', 'Merge', 'Replace', 'Append', 'Prepend', 'Content', 'Condition']);

export function isGuidSelectorAttribute(context: AssetContext): boolean {
  if (context.kind !== 'attribute') { return false; }
  const node = context.node;
  if (!node || !['ModOp', 'Group', 'Include'].includes(node.name)) { return false; }
  return node.name === 'ModOp' && context.attributeName === 'GUID' || xpathAttributes.has(context.attributeName ?? '');
}

/** Only GUID-valued selector tokens count; numeric XPath comparisons are not GUIDs. */
export function selectorGuidAtPosition(document: vscode.TextDocument, position: vscode.Position, context: AssetContext): string | undefined {
  if (!isGuidSelectorAttribute(context)) { return undefined; }
  const source = document.getText();
  const offset = document.offsetAt(position);
  const start = context.replaceStart, end = context.replaceEnd;
  for (const match of source.slice(start, end).matchAll(/[+-]?\d+/g)) {
    const from = start + match.index!, to = from + match[0].length;
    if (offset < from || offset > to) { continue; }
    if (context.attributeName === 'GUID') { return match[0]; }
    const prefix = source.slice(start, from);
    if (/(?:@|\b(?:GUID|Guid)\s*=\s*(?:["']|&quot;|&apos;)?\s*)$/.test(prefix)) { return match[0]; }
  }
  return undefined;
}
