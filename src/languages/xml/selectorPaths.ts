import type { AssetContext } from './assetContext';
import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadataModel';
import { childFields } from './assetRules';

export interface SelectorStep { axis: 'child' | 'descendant'; names?: readonly string[]; }
export interface ParsedSelector { steps: readonly SelectorStep[]; supported: boolean; }
export interface SelectorPath extends ParsedSelector {
  body: readonly string[];
  sibling: boolean;
  /** Native merge accepts one payload wrapper with the same name as its target. */
  legacyMerge?: boolean;
}
export interface SelectorContexts { contexts: AssetContext[]; complete: boolean; }
const descriptors = new Map<string, ParsedSelector>();
const maxEntries = 128, maxText = 32768, maxLength = 4096, maxCandidates = 64, maxVisits = 20000;
let retainedText = 0;
const xmlName = /^[A-Za-z_][\w.-]*$/;
const wrapperNames = new Map<string, string[]>([
  ['Vector', ['Item', 'VectorElement', 'InheritedIndex', 'InheritanceMapV2', 'Entry', 'Index', 'TemplateName']],
  ['Variable', ['Value', 'IsVariable']], ['FloatOrPercental', ['Value', 'Percental']], ['Upgrade', ['Value', 'Percental']],
  ['Color', ['None', 'HighContrast', 'Tritanopia', 'Protanopia', 'Deuteranopia', 'ColorMode']]
]);

/** Split only at the outer expression level; quoted XPath literals remain opaque. */
function splitBoolean(text: string, operator: string): string[] {
  let quote = '', depth = 0, start = 0;
  const parts: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) { quote = ''; } continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(' || c === '[') { depth++; }
    else if (c === ')' || c === ']') { depth--; }
    else if (!depth && text.slice(i, i + operator.length) === operator
      && !/[\w:.-]/.test(text[i - 1] ?? '') && !/[\w:.-]/.test(text[i + operator.length] ?? '')) {
      parts.push(text.slice(start, i)); start = i + operator.length; i += operator.length - 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}
function namesFromPredicate(text: string, depth = 0): string[] | undefined {
  if (depth > 16) { return undefined; }
  text = text.trim();
  if (text[0] === '(') {
    let level = 0, quote = '', closes = -1;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) { if (c === quote) { quote = ''; } }
      else if (c === '"' || c === "'") { quote = c; }
      else if (c === '(') { level++; }
      else if (c === ')' && --level === 0) { closes = i; break; }
    }
    if (closes === text.length - 1) { return namesFromPredicate(text.slice(1, -1), depth + 1); }
  }
  const alternatives = splitBoolean(text, 'or');
  if (alternatives.length > 1) {
    const sets = alternatives.map(part => namesFromPredicate(part, depth + 1));
    return sets.some(set => set === undefined) ? undefined : [...new Set(sets.flatMap(set => set!))];
  }
  const conjunctions = splitBoolean(text, 'and');
  if (conjunctions.length > 1) {
    const sets = conjunctions.map(part => namesFromPredicate(part, depth + 1)).filter((set): set is string[] => set !== undefined);
    return sets.length ? sets.reduce((left, right) => left.filter(name => right.includes(name))) : undefined;
  }
  const self = text.match(/^self::([A-Za-z_][\w.-]*)$/);
  return self ? [self[1]] : undefined;
}

/** Bounded, document-independent cache: no XML nodes, asset data, or ModOp identities are retained. */
export function parseSelectorPath(path: string): ParsedSelector {
  const cached = descriptors.get(path);
  if (cached) { return cached; }
  const unsupported: ParsedSelector = { steps: [], supported: false };
  if (path.length > maxLength) { return unsupported; }
  const steps: SelectorStep[] = [];
  let cursor = 0, axis: SelectorStep['axis'] = 'child', supported = true;
  while (cursor < path.length) {
    if (path[cursor] === '/') {
      axis = path[cursor + 1] === '/' ? 'descendant' : 'child';
      cursor += axis === 'descendant' ? 2 : 1;
      if (path[cursor] === '/') { supported = false; break; }
      continue;
    }
    const start = cursor;
    while (cursor < path.length && path[cursor] !== '/' && path[cursor] !== '[') { cursor++; }
    const name = path.slice(start, cursor).trim();
    if (!xmlName.test(name) && !['*', '.', '..'].includes(name)) { supported = false; break; }
    let names: string[] | undefined = name === '*' ? undefined : [name];
    while (path[cursor] === '[') {
      const predicateStart = ++cursor;
      let brackets = 1, quote = '';
      for (; cursor < path.length; cursor++) {
        const c = path[cursor];
        if (quote) { if (c === quote) { quote = ''; } }
        else if (c === '"' || c === "'") { quote = c; }
        else if (c === '[') { brackets++; }
        else if (c === ']' && --brackets === 0) { break; }
      }
      if (brackets) { supported = false; break; }
      const restricted = namesFromPredicate(path.slice(predicateStart, cursor));
      if (restricted) { names = names ? names.filter(value => restricted.includes(value)) : restricted; }
      cursor++;
    }
    if (!supported) { break; }
    steps.push({ axis, names }); axis = 'child';
    if (path[cursor] !== '/' && cursor < path.length) { supported = false; break; }
  }
  const result = { steps, supported };
  while (descriptors.size >= maxEntries || retainedText + path.length > maxText) {
    const first = descriptors.keys().next().value!; retainedText -= first.length; descriptors.delete(first);
  }
  descriptors.set(path, result); retainedText += path.length;
  return result;
}

interface SchemaNode { path: string[]; field?: FieldDefinition; }
interface SearchResult { nodes: SchemaNode[]; complete: boolean; }
const searches = new WeakMap<AssetMetadata, Map<string, SearchResult>>();
const fieldComplete = (field: FieldDefinition) => field.childrenComplete !== false && field.dataType !== 'Unknown';
function children(metadata: AssetMetadata, node: SchemaNode, names?: readonly string[]): SchemaNode[] {
  const last = node.path[node.path.length - 1];
  if (!node.path.length) { return [{ path: ['Asset'] }]; }
  if (node.path.length === 1 && last === 'Asset') { return [{ path: ['Asset', 'Values'] }]; }
  if (node.path.length === 2 && last === 'Values') {
    const properties = names ? names.filter(name => metadata.properties.has(name)) : [...metadata.properties.keys()];
    return properties.map(name => ({ path: [...node.path, name] }));
  }
  const fields = node.field ? childFields(metadata, node.field) : metadata.properties.get(last)?.fields ?? [];
  return fields.filter(field => !names || names.includes(field.name)).map(field => ({ path: [...node.path, field.name], field }));
}
function atPath(metadata: AssetMetadata, path: string[]): SchemaNode {
  let node: SchemaNode = { path: [] };
  for (const name of path) {
    node = children(metadata, node).find(child => child.path[child.path.length - 1] === name) ?? { path: [...node.path, name] };
  }
  return node;
}
function descendant(metadata: AssetMetadata, names: readonly string[] | undefined): SearchResult {
  const key = JSON.stringify(names ?? '*');
  let cache = searches.get(metadata);
  if (!cache) { cache = new Map(); searches.set(metadata, cache); }
  const previous = cache.get(key); if (previous) { return previous; }
  const result: SearchResult = { nodes: [], complete: true };
  const pending: SchemaNode[] = [{ path: [] }];
  // Arrays share one item definition across every dataset member. Test that
  // definition before expanding rows; otherwise a single lookup could walk
  // millions of identical matrix/array branches.
  const contains = new Map<FieldDefinition, boolean>();
  const canContain = (field: FieldDefinition, depth = 0): boolean => {
    if (!names) { return true; }
    const known = contains.get(field); if (known !== undefined) { return known; }
    if (depth > 24) { return true; }
    const found = names.includes(field.name) || names.some(name => (wrapperNames.get(field.dataType) ?? []).includes(name))
      || ['Array', 'Matrix'].includes(field.dataType) && names.some(name => (metadata.datasets.get(field.dataSet ?? '') ?? []).includes(name)
        || (metadata.datasets.get(field.innerDataSet ?? '') ?? []).includes(name))
      || field.children.some(child => canContain(child, depth + 1));
    contains.set(field, found); return found;
  };
  let visits = 0;
  while (pending.length) {
    const current = pending.pop()!;
    if (++visits > maxVisits || current.path.length > 24) { result.complete = false; break; }
    if (current.field && !canContain(current.field)) { continue; }
    if (current.path.length && (!names || names.includes(current.path[current.path.length - 1]))) {
      result.nodes.push(current);
      if (result.nodes.length > maxCandidates) { result.complete = false; break; }
    }
    // Auto-created assets can recurse into the complete property schema forever.
    // Nested AutoCreateAsset/Values repeat the same property schema already
    // visited at the root; they do not add new property-relative definitions.
    if (current.field?.dataType === 'AutoCreateAsset') { continue; }
    pending.push(...children(metadata, current));
  }
  if (cache.size >= 8) { cache.delete(cache.keys().next().value!); }
  cache.set(key, result);
  return result;
}

/** Resolve against small property definitions; never evaluate XPath against game asset XML. */
export function resolveSelectorContexts(metadata: AssetMetadata, context: AssetContext): SelectorContexts {
  const selector = context.selectorPath;
  if (!selector) { return { contexts: [context], complete: !context.pathUncertain }; }
  if (!selector.supported) { return { contexts: [], complete: false }; }
  let nodes: SchemaNode[] = [{ path: [] }], complete = true;
  // /Values is the customary game shorthand for /Asset/Values.
  if (selector.steps[0]?.axis === 'child' && selector.steps[0].names?.[0] === 'Values') { nodes = [{ path: ['Asset'] }]; }
  for (const step of selector.steps) {
    if (step.names?.length === 1 && step.names[0] === '.') { continue; }
    if (step.names?.length === 1 && step.names[0] === '..') {
      nodes = nodes.map(node => atPath(metadata, node.path.slice(0, -1))); continue;
    }
    let next: SchemaNode[];
    if (step.axis === 'descendant') {
      const found = descendant(metadata, step.names);
      complete &&= found.complete;
      next = found.nodes.filter(candidate => nodes.some(parent => candidate.path.length > parent.path.length
        && parent.path.every((name, index) => candidate.path[index] === name)));
    } else {
      if (nodes.some(node => node.field && !fieldComplete(node.field))) { complete = false; }
      next = nodes.flatMap(node => children(metadata, node, step.names)).filter(candidate => !step.names || step.names.includes(candidate.path[candidate.path.length - 1]));
    }
    const unique = new Map(next.map(node => [node.path.join('/'), node]));
    if (unique.size > maxCandidates) { return { contexts: [], complete: false }; }
    nodes = [...unique.values()];
  }
  if (selector.sibling) {
    nodes = nodes.map(node => atPath(metadata, node.path.slice(0, -1)));
  }
  // The concrete patch body can identify a field which is not declared on one
  // candidate. Keep that candidate so validation can require agreement.
  const contexts = nodes.map(node => {
    const target = selector.legacyMerge && selector.body[0] === node.path[node.path.length - 1]
      ? node.path.slice(0, -1) : node.path;
    const effectivePath = [...target, ...selector.body];
    const values = effectivePath.lastIndexOf('Values');
    return { ...context, selectorPath: undefined, pathUncertain: false, effectivePath,
      propertyName: values >= 0 ? effectivePath[values + 1] : undefined,
      fieldPath: values >= 0 ? effectivePath.slice(values + 2) : [], containerName: effectivePath[effectivePath.length - 1] };
  });
  return { contexts, complete: complete && contexts.length > 0 };
}
