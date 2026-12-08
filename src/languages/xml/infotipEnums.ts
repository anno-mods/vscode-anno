import type * as vscode from 'vscode';
import { XmlNode, XmlTree } from './assetContext';
import { parseSelectorPath } from './selectorPaths';

export interface InfoTipEnumAnnotation { start: number; end: number; name: string; }

// Anno 1800's numeric layout is different from Anno 117's InfoElement enum.
// Descriptive 1800 labels follow the documented meanings:
// https://anno-mods.github.io/modding-guide/documentation/infotips.html#enums
const infoElements: Readonly<Record<number, string>> = {
  1: 'Headline', 2: 'HeadlineWithSubline', 3: 'TextValue', 4: 'IconTextValue',
  5: 'Description', 6: 'SeparatorLine', 7: 'SourceContainer', 8: 'Container', 9: 'Shortcut',
  10: 'Grid', 11: 'GridElement', 12: 'Container', 13: 'Container', 14: 'ActionDescription',
  16: 'Category', 17: 'DescriptionFixedWidth', 18: 'FluffText', 19: 'Template'
};
const visibilityElements: Readonly<Record<number, string>> = { 0: 'None', 1: 'Condition', 2: 'Group' };
const operators: Readonly<Record<number, string>> = { 0: 'And', 1: 'Or' };
const comparisons: Readonly<Record<number, string>> = {
  0: 'Equal', 1: 'NotEqual', 2: 'LessThan', 3: 'LessThanOrEqual', 4: 'GreaterThanOrEqual', 5: 'GreaterThan'
};
const results: Readonly<Record<number, string>> = { 0: 'Bool', 1: 'Int', 2: 'Float' };
const visibilityFields: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  ElementType: visibilityElements, OperatorType: operators, CompareOperator: comparisons, ResultType: results
};

/** Annotate legacy numeric leaves, keeping wrapper nodes and unrelated XML clear. */
export function collectInfoTipEnumAnnotations(document: Pick<vscode.TextDocument, 'fileName' | 'uri'>, tree: XmlTree): InfoTipEnumAnnotation[] {
  const targets: InfoTipEnumAnnotation[] = [];
  const fileContext = document.uri.scheme === 'annoinfotip7' || /(?:^|[/\\])infotips[/\\]|(?:^|[/\\])export\.bin(?:\.xml)?$/i.test(document.fileName);
  const visit = (node: XmlNode, infotip: boolean) => {
    if (node.name === 'ModValue') { return; }
    infotip ||= node.name === 'InfoTipData' || node.name === 'ModOp'
      && /(?:^|[/\[])\/?(?:InfoTipData|InfoElement|VisibilityElement)(?:[/\[\]]|$)/.test(node.attributes.Path ?? '');
    if (infotip && !node.children.length && node.complete) {
      // 1800 wraps visibility enums in a second element of the same name.
      const owner = node.parent?.name === node.name ? node.parent.parent : node.parent;
      let ownerName = owner?.name, fieldName = node.name;
      const text = node.text.trim();
      const operation = node.name === 'ModOp' ? node : owner?.name === 'ModOp' ? owner : undefined;
      if (operation && (node.name !== 'ModOp' || text && /^(replace|merge)$/i.test(node.attributes.Type ?? ''))) {
        const selector = parseSelectorPath(operation.attributes.Path ?? '');
        if (selector.supported && selector.steps.every(step => step.names?.length === 1)) {
          const names = selector.steps.map(step => step.names![0]);
          if (node.name === 'ModOp') { fieldName = names.pop() ?? ''; }
          while (names[names.length - 1] === fieldName) { names.pop(); }
          ownerName = names[names.length - 1];
        }
      }
      const table = ownerName === 'VisibilityElement' ? visibilityFields[fieldName]
        : ownerName === 'InfoElement' && fieldName === 'ElementType' ? infoElements : undefined;
      // Empty elements serialize as zero. Incomplete edits and substitutions
      // do not represent a known enum value.
      const number = text === '' ? 0 : /^\+?\d+$/.test(text) ? Number(text) : NaN;
      const name = table?.[number];
      if (name) { targets.push({ start: node.start, end: node.end, name }); }
    }
    for (const nested of node.children) { visit(nested, infotip); }
  };
  for (const root of tree.roots) { visit(root, fileContext); }
  return targets;
}
