import type { AssetMetadata, FieldDefinition } from '../../data/assetMetadata';
import type { AssetContext } from './assetContext';
import { templateCompatibility } from '../../data/templateCompatibility';

/** Resolve conditional serialized values identically for completion, hover and validation. */
export function resolvedFieldForContext(metadata: AssetMetadata, context: AssetContext): FieldDefinition | undefined {
  if (!context.propertyName) {
    return context.node?.name === 'BaseAssetGUID' && context.node.parent?.name === 'Asset'
      ? { name: 'BaseAssetGUID', dataType: 'Asset', children: [] } : undefined;
  }
  const property = metadata.properties.get(context.propertyName);
  if (!context.fieldPath.length && property?.modded) {
    return { name: property.name, dataType: 'Struct', children: property.fields, description: property.description };
  }
  const field = fieldAtPath(metadata, context.propertyName, context.fieldPath);
  if (field?.variableType && context.node?.name === 'Value') {
    const owner = fieldAtPath(metadata, context.propertyName, context.fieldPath.slice(0, -1));
    const isVariable = context.node.parent?.children.find(child => child.name === 'IsVariable')?.text.trim()
      ?? (owner ? childFields(metadata, owner).find(child => child.name === 'IsVariable')?.defaultValue : undefined);
    const literalTypes = new Map([['Asset', 'Asset'], ['Int', 'Integer'], ['Integer', 'Integer'], ['Float', 'Float'],
      ['Bool', 'Boolean'], ['Boolean', 'Boolean'], ['UiText', 'Text'], ['Text', 'Text']]);
    return isVariable === '1' ? { ...field, dataType: 'String', neededProperty: undefined, allowedTemplates: undefined }
      : { ...field, dataType: literalTypes.get(field.variableType) ?? 'String' };
  }
  return field;
}

/** Follow serialized XML paths, including the wrappers used by vector and array fields. */
export function fieldAtPath(metadata: AssetMetadata, property: string, path: string[]): FieldDefinition | undefined {
  let fields = metadata.properties.get(property)?.fields;
  let field: FieldDefinition | undefined;
  for (const name of path) {
    field = fields?.find(candidate => candidate.name === name);
    if (!field) { return undefined; }
    fields = childFields(metadata, field);
  }
  return field;
}

const structuredColors = new WeakMap<AssetMetadata, boolean>();
function hasStructuredColors(metadata: AssetMetadata): boolean {
  let known = structuredColors.get(metadata);
  if (known !== undefined) { return known; }
  const inspect = (fields: FieldDefinition[]): boolean => fields.some(field =>
    field.dataType === 'Color' && field.children.some(child => ['None', 'HighContrast', 'ColorMode'].includes(child.name)) || inspect(field.children));
  known = [...metadata.properties.values()].some(property => inspect(property.fields));
  structuredColors.set(metadata, known);
  return known;
}

/** These are verified serialization wrappers, not additional required fields or inferred value restrictions. */
function specialChildren(metadata: AssetMetadata, field: FieldDefinition): FieldDefinition[] {
  const open = (name: string, description?: string): FieldDefinition => ({ name, dataType: 'Unknown', children: [], description, childrenComplete: false });
  if (field.dataType === 'Variable') {
    return [{ ...open('Value', 'A literal value, or a variable name when IsVariable is 1.'), variableType: field.variableType,
      neededProperty: field.neededProperty, allowedTemplates: field.allowedTemplates },
    { ...open('IsVariable', 'Use 1 for a named variable; use 0 for a literal value.'), dataType: 'Boolean' }];
  }
  if (['FloatOrPercental', 'Upgrade'].includes(field.dataType)) {
    return [open('Value', 'Numeric value.'), { ...open('Percental', 'Use 1 for a percentage; use 0 for an absolute value.'), dataType: 'Boolean' }];
  }
  if (field.dataType === 'Color' && hasStructuredColors(metadata)) {
    return ['None', 'HighContrast', 'Tritanopia', 'Protanopia', 'Deuteranopia', 'ColorMode'].map(name => open(name,
      name === 'ColorMode' ? 'Color selection mode.' : 'Packed color value for this accessibility mode.'));
  }
  if (field.dataType === 'Matrix') {
    return (metadata.datasets.get(field.dataSet ?? '') ?? []).map(name => ({ name, dataType: 'Struct', childrenComplete: false,
      children: (metadata.datasets.get(field.innerDataSet ?? '') ?? []).map(column => open(column, 'Matrix cell value.')) }));
  }
  return [];
}

export function childrenAreComplete(field: FieldDefinition): boolean {
  return field.childrenComplete !== false && !['Variable', 'FloatOrPercental', 'Upgrade', 'Color', 'Matrix'].includes(field.dataType);
}

export function childFields(metadata: AssetMetadata, field: FieldDefinition): FieldDefinition[] {
  if (field.dataType === 'AutoCreateAsset') {
    return [{ name: 'Template', dataType: 'Template', children: [], neededProperty: field.neededProperty,
      allowedTemplates: field.allowedTemplates, allowedProperties: field.allowedProperties },
      { name: 'IsBaseAutoCreateAsset', dataType: 'Boolean', children: [] },
      { name: 'Values', dataType: 'Struct', children: [...metadata.properties.values()].map(property => ({ name: property.name, dataType: 'Struct', children: property.fields })) }];
  }
  if (field.dataType === 'Vector') {
    if (!field.children.length) { return [{ name: 'Item', dataType: 'Unknown', children: [], childrenComplete: false }]; }
    return [{ name: 'Item', dataType: 'Struct', children: [{ name: 'VectorElement', dataType: 'Struct', children: [{ name: 'InheritedIndex', dataType: 'Integer', children: [] }, { name: 'InheritanceMapV2', dataType: 'Struct', childrenComplete: false, children: [{ name: 'Entry', dataType: 'Struct', childrenComplete: false, children: [{ name: 'Index', dataType: 'Integer', children: [] }, { name: 'TemplateName', dataType: 'String', children: [] }] }] }] }, ...field.children] }];
  }
  if (field.dataType === 'Array') {
    return (metadata.datasets.get(field.dataSet ?? '') ?? []).map(name => ({ name,
      dataType: field.children.length ? 'Struct' : 'Unknown', children: field.children,
      childrenComplete: field.children.length ? undefined : false }));
  }
  const fallback = specialChildren(metadata, field);
  if (!fallback.length) { return field.children; }
  const merged = new Map(fallback.map(child => [child.name, child]));
  for (const child of field.children) {
    const confirmed = merged.get(child.name);
    merged.set(child.name, { ...confirmed, ...child, dataType: child.dataType === 'Unknown' && confirmed ? confirmed.dataType : child.dataType });
  }
  return [...merged.values()];
}

export function fieldsAtPath(metadata: AssetMetadata, property: string, path: string[]): FieldDefinition[] | undefined {
  if (!path.length) { return metadata.properties.get(property)?.fields; }
  const field = fieldAtPath(metadata, property, path);
  if (!field) { return undefined; }
  const children = childFields(metadata, field);
  return children.length || ['Struct', 'Vector', 'Array', 'AutoCreateAsset'].includes(field.dataType) ? children : undefined;
}

export function choicesForField(metadata: AssetMetadata, field: FieldDefinition): string[] {
  if (field.dataType === 'Boolean') { return ['0', '1']; }
  if (field.dataType === 'Choice' || field.dataType === 'Flags') { return metadata.datasets.get(field.dataSet ?? '') ?? []; }
  return [];
}

export function isReference(field: FieldDefinition): boolean {
  return ['Asset', 'Text'].includes(field.dataType);
}

export function isRepeatable(parent: FieldDefinition | undefined, childName: string): boolean {
  return parent?.dataType === 'Vector' && childName === 'Item' || parent?.name === 'InheritanceMapV2' && childName === 'Entry';
}

/** Validate only types whose serialized syntax is known, never infer enums from observed assets. */
export function valueProblem(metadata: AssetMetadata, field: FieldDefinition, raw: string): string | undefined {
  const value = raw.trim();
  // Empty values commonly reset a field to its default; the game supplies omitted defaults.
  if (!value || value === '[NONE]' && ['Choice', 'Flags'].includes(field.dataType)) { return undefined; }
  const choices = choicesForField(metadata, field);
  if (field.dataType === 'Template' && !metadata.templatesUncertain && !metadata.templates.has(value)) { return `Unknown asset template: ${value}.`; }
  if (field.dataType === 'Template' && !metadata.templatesUncertain && metadata.templates.has(value)
    && templateCompatibility(metadata, field, value) === 'excluded') { return `Template ${value} is not allowed here.`; }
  if (field.dataType === 'Boolean' && !choices.includes(value)) { return 'Expected 0 or 1.'; }
  if (field.dataType === 'Choice' && choices.length && !choices.includes(value)) { return `Unknown ${field.dataSet ?? 'choice'} value: ${value}.`; }
  if (field.dataType === 'Flags' && choices.length) {
    const invalid = value.split(';').map(part => part.trim()).filter(part => part && !choices.includes(part));
    if (invalid.length) { return `Unknown ${field.dataSet ?? 'flag'} value: ${invalid.join(', ')}.`; }
  }
  if (['Integer', 'Int64', 'UnsignedInt64', 'Float', 'Asset', 'Text'].includes(field.dataType)) {
    const integer = field.dataType !== 'Float';
    const pattern = integer ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
    if (!pattern.test(value)) { return `Expected ${integer ? 'an integer' : 'a number'}${isReference(field) ? ' GUID' : ''}.`; }
    if (field.dataType === 'UnsignedInt64' && BigInt(value) < 0n) { return 'Expected a non-negative integer.'; }
    const number = Number(value);
    if (!Number.isFinite(number)) { return 'Number is outside the supported range.'; }
    if (field.min !== undefined && number < field.min) { return `Value must be at least ${field.min}.`; }
    if (field.max !== undefined && number > field.max) { return `Value must be at most ${field.max}.`; }
    if (field.dataType === 'Int64' && (BigInt(value) < -9223372036854775808n || BigInt(value) > 9223372036854775807n)) { return 'Value is outside the signed 64-bit range.'; }
    if (field.dataType === 'UnsignedInt64' && BigInt(value) > 18446744073709551615n) { return 'Value is outside the unsigned 64-bit range.'; }
  }
  return undefined;
}

export function allowedTemplateNames(metadata: AssetMetadata, field: FieldDefinition): string[] {
  return [...metadata.templates.keys()].filter(name => templateCompatibility(metadata, field, name) !== 'excluded');
}

export function isKnownScalar(field: FieldDefinition): boolean {
  return ['Integer', 'Int64', 'UnsignedInt64', 'Float', 'Boolean', 'String', 'FileName', 'Text', 'Asset', 'Choice', 'Flags', 'Template'].includes(field.dataType);
}

export function acceptsReference(metadata: AssetMetadata, field: FieldDefinition, templateName: string): boolean {
  const template = metadata.templates.get(templateName);
  const needed = field.neededProperty?.split(';').map(name => name.trim()).filter(Boolean);
  if (field.allowedTemplates?.length && !field.allowedTemplates.includes(templateName)) { return false; }
  return !needed?.length || !!template && needed.some(name => template.properties.includes(name));
}
