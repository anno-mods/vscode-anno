import * as xmldoc from 'xmldoc';

export interface FieldDefinition {
  name: string;
  dataType: string;
  variableType?: string;
  children: FieldDefinition[];
  /** False when children are examples from defaults rather than a complete declaration. */
  childrenComplete?: boolean;
  dataSet?: string;
  innerDataSet?: string;
  description?: string;
  neededProperty?: string;
  allowedTemplates?: string[];
  allowedProperties?: string[];
  min?: number;
  max?: number;
  defaultValue?: string;
  allowEmpty?: boolean;
}

export interface PropertyDefinition {
  name: string;
  fields: FieldDefinition[];
  description?: string;
  /** Editor-only mod property, intentionally absent from engine templates. */
  modded?: boolean;
}
export interface TemplateDefinition { name: string; properties: string[]; modded?: boolean; }
export interface AssetMetadata {
  templates: Map<string, TemplateDefinition>;
  properties: Map<string, PropertyDefinition>;
  datasets: Map<string, string[]>;
  /** Mod template patches could not be evaluated precisely. */
  templatesUncertain?: boolean;
  /** Declared dependencies unavailable in this mod's scope. */
  unresolvedDependencies?: string[];
}

function children(node: xmldoc.XmlElement): xmldoc.XmlElement[] {
  return node.children.filter((child): child is xmldoc.XmlElement => child.type === 'element');
}

function visit(node: xmldoc.XmlElement, callback: (node: xmldoc.XmlElement) => void) {
  callback(node);
  for (const child of children(node)) { visit(child, callback); }
}

function field(node: xmldoc.XmlElement): FieldDefinition {
  const list = (name: string) => node.childNamed(name)?.val.split(';').map(value => value.trim()).filter(Boolean);
  const numeric = (name: string) => {
    const value = node.childNamed(name)?.val;
    return value !== undefined && value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined;
  };
  return {
    name: node.valueWithPath('Name') ?? '',
    dataType: node.valueWithPath('DataType') ?? 'Unknown',
    variableType: node.childNamed('VariableType')?.val,
    children: (node.childNamed('Items')?.childrenNamed('ValueDefinition') ?? []).map(field),
    dataSet: node.childNamed('DataSet')?.val,
    innerDataSet: node.childNamed('InnerDataSet')?.val,
    description: node.childNamed('Description')?.val,
    neededProperty: node.childNamed('NeededProperty')?.val,
    allowedTemplates: list('AllowedTemplates'),
    allowedProperties: list('AllowedProperties'),
    min: numeric('Min'), max: numeric('Max'),
    allowEmpty: node.childNamed('AllowEmpty') ? node.childNamed('AllowEmpty')!.val === '1' : undefined
  };
}

/** Definition metadata is authoritative; defaults never imply required fields. */
export function parseAssetMetadata(sources: { templates: string; properties: string; datasets?: string; defaults?: string }): AssetMetadata {
  const result: AssetMetadata = { templates: new Map(), properties: new Map(), datasets: new Map() };
  const propertyDocument = new xmldoc.XmlDocument(sources.properties);
  visit(propertyDocument, node => {
    if (node.name !== 'Property') { return; }
    const name = node.childNamed('Name')?.val;
    if (name) { result.properties.set(name, { name, fields: node.childrenNamed('ValueDefinition').map(field) }); }
  });
  visit(new xmldoc.XmlDocument(sources.templates), node => {
    if (node.name !== 'Template') { return; }
    const name = node.childNamed('Name')?.val;
    const properties = node.childNamed('Properties');
    if (name) { result.templates.set(name, { name, properties: properties ? children(properties).map(child => child.name) : [] }); }
  });
  if (sources.datasets) {
    visit(new xmldoc.XmlDocument(sources.datasets), node => {
      const name = node.childNamed('Name')?.val;
      if (node.name === 'DataSet' && name) {
        result.datasets.set(name, (node.childNamed('Items')?.childrenNamed('Item') ?? []).map(item => item.childNamed('Name')?.val ?? '').filter(Boolean));
      }
    });
  }
  {
    const inferChildren = (fields: FieldDefinition[], node: xmldoc.XmlElement) => {
      for (const child of children(node)) {
        if (child.name === 'ContainerValues') { continue; }
        let definition = fields.find(candidate => candidate.name === child.name);
        if (!definition) {
          definition = { name: child.name, dataType: 'Unknown', children: [], childrenComplete: false };
          fields.push(definition);
        }
        if (children(child).length) { inferChildren(definition.children, child); }
        else { definition.defaultValue = child.val; }
      }
    };
    const apply = (fields: FieldDefinition[], node: xmldoc.XmlElement, container: boolean) => {
      // Defaults can declare serialized fields missing from the editor metadata
      // (e.g. 1800 AvailableOnPlatform). Their existence is known, their type is not.
      for (const value of children(node)) {
        if (value.name !== 'ContainerValues' && !fields.some(definition => definition.name === value.name)) {
          const inferred: FieldDefinition = { name: value.name, dataType: 'Unknown', children: [], childrenComplete: false };
          inferChildren(inferred.children, value);
          fields.push(inferred);
        }
      }
      for (const definition of fields) {
        const value = node.childNamed(definition.name);
        if (!value) { continue; }
        if (definition.children.length === 0 && children(value).length === 0) { definition.defaultValue = value.val; }
        if (['Variable', 'FloatOrPercental', 'Upgrade', 'Color', 'Time'].includes(definition.dataType)
          && (definition.children.length === 0 || definition.childrenComplete === false) && children(value).length) {
          definition.childrenComplete = false;
          inferChildren(definition.children, value);
        }
        if (definition.dataType === 'Struct') { apply(definition.children, value, container); }
        else if (container && ['Vector', 'Array'].includes(definition.dataType)) { apply(definition.children, value, false); }
      }
    };
    const defaultDocuments = [propertyDocument];
    if (sources.defaults) { defaultDocuments.push(new xmldoc.XmlDocument(sources.defaults)); }
    for (const source of defaultDocuments) {
      visit(source, node => {
        if (node.name !== 'DefaultValues' && node.name !== 'DefaultContainerValues') { return; }
        for (const property of children(node)) {
          const definition = result.properties.get(property.name);
          if (definition) { apply(definition.fields, property, node.name === 'DefaultContainerValues'); }
        }
      });
    }
  }
  return result;
}

export interface SerializedAssetMetadata {
  templates: [string, TemplateDefinition][];
  properties: [string, PropertyDefinition][];
  datasets: [string, string[]][];
}

export function serializeMetadata(metadata: AssetMetadata): SerializedAssetMetadata {
  return { templates: [...metadata.templates], properties: [...metadata.properties], datasets: [...metadata.datasets] };
}

export function deserializeMetadata(metadata: SerializedAssetMetadata): AssetMetadata {
  return { templates: new Map(metadata.templates), properties: new Map(metadata.properties), datasets: new Map(metadata.datasets) };
}
