import type * as vscode from 'vscode';
import { getForDocument } from '../../editor/modContext';
import { SymbolRegistry } from '../../data/symbols';
import { parseSelectorPath, SelectorPath } from './selectorPaths';

export interface XmlNode {
  name: string;
  start: number;
  nameStart: number;
  openEnd: number;
  end: number;
  closeStart?: number;
  parent?: XmlNode;
  children: XmlNode[];
  attributes: Record<string, string>;
  text: string;
  complete?: boolean;
  selfClosing?: boolean;
}
export interface XmlProblem { start: number; end: number; message: string }
export interface XmlTree {
  roots: XmlNode[];
  problems: XmlProblem[];
  excluded: { start: number; end: number; kind: 'comment' | 'cdata' | 'declaration' }[];
}

/** Global patch warnings belong to the opening ModOps tag, after any declaration or comments. */
export function globalWarningOffsets(source: string, tree: XmlTree = parseXml(source)): { start: number; end: number } {
  const root = tree.roots.find(node => node.name === 'ModOps') ?? tree.roots[0];
  if (root) { return { start: root.start, end: root.openEnd }; }
  const lineEnd = source.search(/[\r\n]/);
  return { start: 0, end: lineEnd < 0 ? source.length : lineEnd };
}

/** Asset references can also be named Asset; only document/patch objects own headers. */
export function isAssetNode(node: XmlNode): boolean {
  if (node.name !== 'Asset') { return false; }
  const parent = node.parent;
  if (!parent || ['ModOps', 'Group', 'AssetList'].includes(parent.name)) { return true; }
  if (parent.name !== 'ModOp') { return false; }
  const shorthand = ['Add', 'Merge', 'Replace', 'Append', 'Prepend', 'Remove'].find(name => parent.attributes[name] !== undefined);
  const selector = parseSelectorPath(parent.attributes[shorthand ?? 'Path'] ?? '/');
  return !parent.attributes.Property && !(shorthand && parent.attributes.GUID && selector.steps[0]?.names?.[0] !== 'Asset')
    && !selector.steps.some(step => step.names?.includes('Values'));
}
export interface AssetContext {
  tree: XmlTree;
  node?: XmlNode;
  valueNode?: XmlNode;
  attributeName?: string;
  templateNames: string[];
  propertyName?: string;
  fieldPath: string[];
  effectivePath: string[];
  containerName?: string;
  kind: 'children' | 'tag' | 'value' | 'attribute' | 'none';
  replaceStart: number;
  replaceEnd: number;
  uncertain: boolean;
  /** The field/property path itself is ambiguous, independently of the owning template. */
  pathUncertain: boolean;
  /** Small selector description; resolved lazily against property definitions. */
  selectorPath?: SelectorPath;
}

const namePattern = /^[A-Za-z_:][\w:.-]*/;
function validXmlCodePoint(value: number): boolean {
  return value === 9 || value === 10 || value === 13 || (value >= 0x20 && value <= 0xd7ff)
    || (value >= 0xe000 && value <= 0xfffd) || (value >= 0x10000 && value <= 0x10ffff);
}
function decode(value: string): string {
  return value.replace(/&(#x[\da-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, key: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (named[key]) { return named[key]; }
    const number = key[1]?.toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    return validXmlCodePoint(number) ? String.fromCodePoint(number) : match;
  });
}

/** A recovering lexer: malformed XML still provides the ancestor tree needed while typing. */
export function parseXml(source: string): XmlTree {
  const tree: XmlTree = { roots: [], problems: [], excluded: [] };
  const stack: XmlNode[] = [];
  const problem = (start: number, end: number, message: string) => tree.problems.push({ start, end: Math.max(start + 1, end), message });
  const entities = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);
  const checkEntities = (value: string, offset: number) => {
    for (const match of value.matchAll(/&(?:#x[\da-fA-F]+|#\d+|[A-Za-z_:][\w:.-]*);|&/g)) {
      const token = match[0];
      const name = token.slice(1, -1);
      const start = offset + match.index!;
      if (token === '&') {
        problem(start, start + 1, 'Invalid XML entity. Escape an ampersand as &amp;.');
      } else if (name.startsWith('#')) {
        const codePoint = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        if (!validXmlCodePoint(codePoint)) { problem(start, start + token.length, 'Character reference is not a valid XML character.'); }
      } else if (!entities.has(name)) {
        problem(start, start + token.length, `Unknown XML entity &${name};.`);
      }
    }
  };
  for (const match of source.matchAll(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/gu)) {
    problem(match.index!, match.index! + match[0].length, 'Character is not allowed in XML.');
  }
  let cursor = 0;
  while (cursor < source.length) {
    if (source[cursor] !== '<') {
      const next = source.indexOf('<', cursor);
      const end = next < 0 ? source.length : next;
      const value = source.slice(cursor, end);
      if (stack.length) { stack[stack.length - 1].text += decode(value); }
      else if (value.replace(/^\uFEFF/, '').trim()) { problem(cursor, end, 'Text is not allowed outside the root element.'); }
      checkEntities(value, cursor);
      const cdataClose = value.indexOf(']]>');
      if (cdataClose >= 0) { problem(cursor + cdataClose, cursor + cdataClose + 3, 'The string "]]>" is only allowed at the end of a CDATA section.'); }
      cursor = end;
      continue;
    }
    const start = cursor;
    const special = source.startsWith('<!--', start) ? ['-->', 4, 'comment'] as const
      : source.startsWith('<![CDATA[', start) ? [']]>', 9, 'cdata'] as const
      : source.startsWith('<?', start) ? ['?>', 2, 'declaration'] as const : undefined;
    if (special) {
      const closing = source.indexOf(special[0], start + special[1]);
      cursor = closing < 0 ? source.length : closing + special[0].length;
      tree.excluded.push({ start, end: cursor, kind: special[2] });
      if (closing < 0) { problem(start, start + special[1], `Unclosed XML ${special[2]}.`); }
      if (special[2] === 'cdata') {
        if (stack.length) { stack[stack.length - 1].text += source.slice(start + special[1], closing < 0 ? cursor : closing); }
        else { problem(start, cursor, 'CDATA is not allowed outside the root element.'); }
      }
      if (special[2] === 'comment') {
        const inner = source.slice(start + 4, closing < 0 ? cursor : closing);
        const invalid = inner.indexOf('--');
        if (invalid >= 0) { problem(start + 4 + invalid, start + 6 + invalid, 'The string "--" is not allowed within XML comments.'); }
        else if (inner.endsWith('-')) { problem(start + 3 + inner.length, start + 4 + inner.length, 'An XML comment cannot end with a hyphen.'); }
      }
      continue;
    }
    // DOCTYPE declarations can contain a quoted or bracketed internal subset. Never expand entities.
    if (source.startsWith('<!', start)) {
      let quote = '', brackets = 0, terminated = false;
      cursor += 2;
      for (; cursor < source.length; cursor++) {
        const char = source[cursor];
        if (quote) { if (char === quote) { quote = ''; } }
        else if (char === '"' || char === "'") { quote = char; }
        else if (char === '[') { brackets++; }
        else if (char === ']') { brackets--; }
        else if (char === '>' && brackets === 0) { cursor++; terminated = true; break; }
      }
      tree.excluded.push({ start, end: cursor, kind: 'declaration' });
      if (!source.startsWith('<!DOCTYPE', start)) { problem(start, cursor, 'Invalid XML declaration.'); }
      else {
        if (!terminated) { problem(start, cursor, 'Unclosed DOCTYPE declaration.'); }
        if (stack.length || tree.roots.length) { problem(start, cursor, 'DOCTYPE must precede the root element.'); }
        // Recognize declared names for well-formedness, but never fetch or expand entities.
        for (const entity of source.slice(start, cursor).matchAll(/<!ENTITY\s+([A-Za-z_:][\w:.-]*)\s/g)) { entities.add(entity[1]); }
      }
      continue;
    }
    const closing = source[start + 1] === '/';
    const nameStart = start + (closing ? 2 : 1);
    const name = source.slice(nameStart).match(namePattern)?.[0];
    if (!name) { problem(start, Math.min(source.length, nameStart + 1), 'Expected an XML element name.'); cursor = nameStart; continue; }
    cursor = nameStart + name.length;
    let quote = '';
    for (; cursor < source.length; cursor++) {
      const char = source[cursor];
      if (quote) {
        if (char === '<') { problem(cursor, cursor + 1, 'A literal "<" is not allowed in an XML attribute value.'); break; }
        if (char === quote) { quote = ''; }
      }
      else if (char === '"' || char === "'") { quote = char; }
      else if (char === '>' || char === '<') { break; }
    }
    const terminated = source[cursor] === '>';
    const end = cursor + (terminated ? 1 : 0);
    if (!terminated) { problem(start, nameStart + name.length, `Unclosed opening tag <${closing ? '/' : ''}${name}>.`); }
    if (closing) {
      if (source.slice(nameStart + name.length, cursor).trim()) { problem(nameStart + name.length, cursor, 'Closing tags cannot have attributes.'); }
      const index = stack.map(node => node.name).lastIndexOf(name);
      if (index < 0) { problem(nameStart, nameStart + name.length, `Unexpected closing tag </${name}>.`); }
      else {
        while (stack.length - 1 > index) {
          const node = stack.pop()!;
          node.end = start;
          problem(node.nameStart, node.nameStart + node.name.length, `Missing closing tag </${node.name}>.`);
        }
        const node = stack.pop()!;
        node.closeStart = start;
        node.end = end;
        node.complete = terminated;
      }
    } else {
      const parent = stack[stack.length - 1];
      if (/\/\s+$/.test(source.slice(nameStart, cursor))) { problem(cursor - 1, cursor, 'Expected > immediately after / in a self-closing tag.'); }
      const node: XmlNode = { name, start, nameStart, openEnd: end, end: source.length,
        parent, children: [], attributes: {}, text: '', complete: false, selfClosing: /\/\s*$/.test(source.slice(nameStart, cursor)) };
      (parent ? parent.children : tree.roots).push(node);
      let attributes = source.slice(nameStart + name.length, cursor).replace(/\/\s*$/, '');
      let position = nameStart + name.length;
      while (attributes.length) {
        const space = attributes.match(/^\s*/)?.[0].length ?? 0;
        position += space; attributes = attributes.slice(space);
        if (!attributes) { break; }
        if (space === 0) { problem(position, position + 1, 'XML attributes must be separated by whitespace.'); }
        const attribute = attributes.match(/^([A-Za-z_:][\w:.-]*)\s*=\s*(["'])([\s\S]*?)\2/);
        if (!attribute) { problem(position, cursor, 'Expected a quoted XML attribute value.'); break; }
        if (Object.prototype.hasOwnProperty.call(node.attributes, attribute[1])) { problem(position, position + attribute[1].length, `Duplicate attribute ${attribute[1]}.`); }
        node.attributes[attribute[1]] = decode(attribute[3]);
        checkEntities(attribute[3], position + attribute[0].indexOf(attribute[2]) + 1);
        position += attribute[0].length; attributes = attributes.slice(attribute[0].length);
      }
      if (node.selfClosing) { node.end = end; node.complete = terminated; }
      else { stack.push(node); }
    }
    cursor = end;
  }
  for (const node of stack) { problem(node.nameStart, node.nameStart + node.name.length, `Missing closing tag </${node.name}>.`); }
  if (!tree.roots.length) { problem(0, Math.min(source.length, 1), 'An XML document must contain a root element.'); }
  if (tree.roots.length > 1) { for (const root of tree.roots.slice(1)) { problem(root.nameStart, root.nameStart + root.name.length, 'An XML document can only have one root element.'); } }
  return tree;
}

function childValue(node: XmlNode, name: string) { return node.children.find(child => child.name === name)?.text.trim(); }
function ancestors(node?: XmlNode): XmlNode[] {
  const result: XmlNode[] = [];
  for (; node; node = node.parent) { result.unshift(node); }
  return result;
}
const nodeIndexes = new WeakMap<XmlTree, XmlNode[]>();
const localAssetIndexes = new WeakMap<XmlTree, Map<string, XmlNode>>();
function indexNodes(tree: XmlTree): XmlNode[] {
  const cached = nodeIndexes.get(tree);
  if (cached) { return cached; }
  const result: XmlNode[] = [];
  const pending = [...tree.roots].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    result.push(node);
    for (let index = node.children.length - 1; index >= 0; index--) { pending.push(node.children[index]); }
  }
  nodeIndexes.set(tree, result);
  return result;
}

export interface ContextOptions {
  resolveGuid?: (guid: string) => { template?: string; baseAsset?: string } | undefined;
  /** A captured source avoids reconstructing the editor buffer for each semantic node. */
  source?: string;
  /** For semantic validation, resolve the supplied node instead of interpreting a cursor in its name. */
  node?: XmlNode;
}

/** Resolve a cursor or node offset without assuming that the document currently has keyboard focus. */
export function resolveAssetContext(document: vscode.TextDocument, offset: number, parsed?: XmlTree, options: ContextOptions = {}): AssetContext {
  const source = options.source ?? document.getText();
  const tree = parsed ?? parseXml(source);
  const result: AssetContext = { tree, templateNames: [], fieldPath: [], effectivePath: [], kind: 'children', replaceStart: offset, replaceEnd: offset, uncertain: false, pathUncertain: false };
  if (!options.node && tree.excluded.some(range => range.start <= offset && offset < range.end)) { result.kind = 'none'; return result; }
  const nodes = indexNodes(tree);
  let node = options.node ?? nodes.filter(candidate => candidate.start < offset && offset < candidate.end && !candidate.selfClosing).pop();
  const opening = options.node ? undefined : nodes.find(candidate => offset >= candidate.nameStart && offset <= candidate.openEnd && (offset <= candidate.nameStart + candidate.name.length || source[candidate.openEnd - 1] !== '>'))
    ?? nodes.find(candidate => offset > candidate.nameStart + candidate.name.length && offset < candidate.openEnd);
  if (options.node) {
    node = options.node;
    result.kind = node.children.length ? 'children' : 'value';
    result.valueNode = node;
    result.replaceStart = node.openEnd;
    result.replaceEnd = node.closeStart ?? node.end;
  } else if (opening) {
    if (offset <= opening.nameStart + opening.name.length) {
      result.kind = 'tag'; result.replaceStart = opening.nameStart; result.replaceEnd = opening.nameStart + opening.name.length;
      node = opening.parent;
    } else {
      result.kind = 'attribute'; node = opening;
      const fragment = source.slice(opening.nameStart + opening.name.length, offset);
      // Match complete attributes before the cursor as units so quotes of the other kind
      // inside XPath predicates do not reset the current attribute.
      const tokens = /([\w:.-]+)\s*=\s*(["'])/g;
      let value: { name: string; quote: string; prefix: string } | undefined;
      for (let token = tokens.exec(fragment); token; token = tokens.exec(fragment)) {
        const closing = fragment.indexOf(token[2], tokens.lastIndex);
        if (closing < 0) {
          value = { name: token[1], quote: token[2], prefix: fragment.slice(tokens.lastIndex) };
          break;
        }
        tokens.lastIndex = closing + 1;
      }
      result.attributeName = value?.name ?? fragment.match(/([\w:.-]+)$/)?.[1];
      if (value) {
        result.replaceStart = offset - value.prefix.length;
        const closing = source.indexOf(value.quote, offset);
        result.replaceEnd = closing >= 0 && closing < opening.openEnd ? closing : offset;
      }
    }
  } else if (source[offset - 1] === '<') {
    result.kind = 'tag';
  } else if (node && node.closeStart !== undefined && offset > node.closeStart) {
    result.kind = 'none';
  } else if (node && !node.children.length && !['ModOps', 'Group', 'ModOp', 'Values'].includes(node.name) && !isAssetNode(node)) {
    result.kind = 'value'; result.valueNode = node;
    result.replaceStart = node.openEnd; result.replaceEnd = node.closeStart ?? node.end;
  }
  result.node = node;
  const history = ancestors(node);
  let localAssets = localAssetIndexes.get(tree);
  if (!localAssets) {
    localAssets = new Map();
    for (const candidate of nodes) {
      if (!isAssetNode(candidate)) { continue; }
      const standard = candidate.children.find(child => child.name === 'Values')?.children.find(child => child.name === 'Standard');
      const guid = standard && childValue(standard, 'GUID');
      if (guid) { localAssets.set(guid, candidate); }
    }
    localAssetIndexes.set(tree, localAssets);
  }
  const resolveGuid = (guid: string, visited = new Set<string>()): string | undefined => {
    if (!guid || visited.has(guid)) { return undefined; }
    visited.add(guid);
    const local = localAssets!.get(guid);
    if (local) { return childValue(local, 'Template') || resolveGuid(childValue(local, 'BaseAssetGUID') ?? '', visited); }
    let symbol;
    try { symbol = options.resolveGuid ? options.resolveGuid(guid) : SymbolRegistry.resolve(guid, getForDocument(document).version, document.fileName); }
    catch { return undefined; }
    return symbol?.template || (symbol?.baseAsset ? resolveGuid(symbol.baseAsset, visited) : undefined);
  };
  const assetIndex = history.map(candidate => isAssetNode(candidate)).lastIndexOf(true);
  result.effectivePath = history.map(candidate => candidate.name);
  result.containerName = node?.name;
  if (assetIndex >= 0) {
    result.effectivePath = history.slice(assetIndex).map(candidate => candidate.name);
    const asset = history[assetIndex];
    const template = childValue(asset, 'Template') || resolveGuid(childValue(asset, 'BaseAssetGUID') ?? '');
    if (template) { result.templateNames = [template]; }
    else { result.uncertain = true; }
    const valuesIndex = history.findIndex((candidate, index) => index > assetIndex && candidate.name === 'Values');
    if (valuesIndex >= 0) {
      result.propertyName = history[valuesIndex + 1]?.name;
      result.fieldPath = history.slice(valuesIndex + 2).map(candidate => candidate.name);
      if (history.length === valuesIndex + 2 && result.kind === 'value') { result.kind = 'children'; }
    }
    return result;
  }
  const modopIndex = history.map(candidate => candidate.name).lastIndexOf('ModOp');
  if (modopIndex < 0) { return result; }
  const modop = history[modopIndex];
  const attributes = modop.attributes;
  const shorthand = ['Add', 'Merge', 'Replace', 'Append', 'Prepend', 'Remove'].find(name => attributes[name] !== undefined);
  const operation = (shorthand ?? attributes.Type ?? '').toLowerCase();
  const legacyMerge = operation === 'merge' && modop.children.length === 1;
  const body = history.slice(modopIndex + 1).map(candidate => candidate.name);
  let path = attributes[shorthand ?? 'Path'] ?? '/';
  let guid = attributes.GUID;
  let base: string[] = attributes.Property ? ['Values', attributes.Property] : guid ? (shorthand ? ['Values'] : ['Asset']) : [];
  if (path.startsWith('@')) {
    const match = path.match(/^@(\d+)(.*)$/);
    if (match) { guid = match[1]; path = match[2] || '/'; base = ['Values']; }
    else { result.uncertain = true; result.pathUncertain = true; }
  }
  const guidPredicate = path.match(/\[\s*(?:Values\/Standard\/GUID|Standard\/GUID)\s*=\s*(['"])([^'"]+)\1\s*\]/);
  if (guidPredicate) { guid = guidPredicate[2]; }
  const templatePredicate = path.match(/\[\s*Template\s*=\s*(['"])([^'"]+)\1\s*\]/);
  if (guid) {
    const template = resolveGuid(guid);
    if (template) { result.templateNames = [template]; } else { result.uncertain = true; }
  } else if (templatePredicate) { result.templateNames = [templatePredicate[2]]; }
  else { result.uncertain = true; }
  const parsedSelector = parseSelectorPath(path);
  const clean = parsedSelector.steps.map(step => step.names?.length === 1 ? step.names[0] : '*').join('/');
  const complex = !parsedSelector.supported || parsedSelector.steps.some((step, index) => !step.names || step.names.length !== 1
    || step.axis === 'descendant' && !(index === 0 && ['Asset', 'Values'].includes(step.names[0])));
  if (complex) {
    result.uncertain = true;
    result.pathUncertain = true;
  }
  let selected = clean.split('/').filter(Boolean);
  if (selected[0] === 'Values' || selected[0] === 'Asset') { base = []; }
  if (complex) {
    const prefix = base[0] === 'Values' ? ['Asset', ...base] : base;
    result.selectorPath = { ...parsedSelector, steps: [...prefix.map(name => ({ axis: 'child' as const, names: [name] })),
      ...parsedSelector.steps], sibling: ['replace', 'append', 'prepend', 'addnextsibling', 'addprevsibling', 'addafter', 'addbefore'].includes(operation),
      legacyMerge, body };
  }
  if (selected[0] === '.') { selected.shift(); }
  selected = [...base, ...selected].reduce<string[]>((segments, segment) => {
    if (segment === '..') { segments.pop(); }
    else if (segment !== '.') { segments.push(segment); }
    return segments;
  }, []);
  if (['replace', 'append', 'prepend', 'addnextsibling', 'addprevsibling', 'addafter', 'addbefore'].includes(operation)) { selected.pop(); }
  if (legacyMerge && body[0] === selected[selected.length - 1]) { selected.pop(); }
  selected.push(...body);
  result.effectivePath = selected;
  result.containerName = selected[selected.length - 1];
  const valuesIndex = selected.lastIndexOf('Values');
  if (valuesIndex >= 0) {
    result.propertyName = selected[valuesIndex + 1];
    result.fieldPath = selected.slice(valuesIndex + 2);
    if (result.propertyName && !result.fieldPath.length && result.kind === 'value') { result.kind = 'children'; }
  }
  return result;
}

export function contextForNode(document: vscode.TextDocument, node: XmlNode, tree: XmlTree, options: ContextOptions = {}): AssetContext {
  return resolveAssetContext(document, node.openEnd, tree, { ...options, node });
}
