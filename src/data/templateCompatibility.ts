import type { AssetMetadata, FieldDefinition } from './assetMetadataModel';

export type TemplateCompatibility = 'compatible' | 'fallback' | 'excluded';

/** Nominal restrictions share the same conservative custom-template fallback everywhere. */
export function nominalTemplateCompatibility(metadata: AssetMetadata, field: FieldDefinition, templateName: string | undefined,
  hasProperty: (property: string) => boolean, customTemplate: boolean): TemplateCompatibility {
  const allowed = field.allowedTemplates ?? [];
  const properties = field.allowedProperties ?? [];
  if (!allowed.length && !properties.length || allowed.includes(templateName ?? '') || properties.some(hasProperty)) { return 'compatible'; }
  if (customTemplate && allowed.some(name => {
    const meaningful = metadata.templates.get(name)?.properties.filter(property => property !== 'Standard') ?? [];
    return meaningful.length > 0 && meaningful.every(hasProperty);
  })) { return 'fallback'; }
  return 'excluded';
}

/** Inline assets have a complete known template definition, rather than serialized/base overrides. */
export function templateCompatibility(metadata: AssetMetadata, field: FieldDefinition, name: string): TemplateCompatibility {
  const template = metadata.templates.get(name);
  if (!template) { return 'excluded'; }
  const hasProperty = (property: string) => template.properties.includes(property);
  const needed = field.neededProperty?.split(';').map(property => property.trim()).filter(Boolean) ?? [];
  if (needed.length && !needed.some(hasProperty)) { return 'excluded'; }
  return nominalTemplateCompatibility(metadata, field, name, hasProperty, !!template.modded);
}
