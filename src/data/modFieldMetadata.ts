import type { AssetMetadata, FieldDefinition } from './assetMetadataModel';
import sharedPools = require('./modFields/shared-pools-and-definitions.json');
import instantResidences = require('./modFields/instant-residences.json');
import compactMenus = require('./modFields/compact-menus.json');
import neighbors = require('./modFields/neighbors.json');
import terracedHouses = require('./modFields/terraced-houses.json');

/** Data-only declarations, shared by bundled catalogs and future mod-supplied files. */
export interface ModFieldCatalog {
  formatVersion: number;
  anno: number;
  modId: string | string[];
  properties?: { name: string; description?: string; fields?: FieldDefinition[] }[];
  extensions?: {
    property: string;
    /** Metadata field names; vector Item wrappers and array dataset keys are implicit. */
    path: string[];
    fields: (Omit<FieldDefinition, 'children'> & { children?: FieldDefinition[] })[];
  }[];
}

const catalogs: readonly ModFieldCatalog[] = [sharedPools, instantResidences, compactMenus, neighbors, terracedHouses];
const views = new WeakMap<AssetMetadata, Map<string, AssetMetadata>>();

function extend(fields: FieldDefinition[], path: string[], additions: NonNullable<ModFieldCatalog['extensions']>[number]['fields']): FieldDefinition[] {
  if (!path.length) {
    const missing = additions.filter(field => !fields.some(existing => existing.name === field.name));
    return missing.length ? [...fields, ...missing.map(field => ({ ...field, children: field.children ?? [] }))] : fields;
  }
  const index = fields.findIndex(field => field.name === path[0]);
  if (index < 0) { return fields; }
  const children = extend(fields[index].children, path.slice(1), additions);
  if (children === fields[index].children) { return fields; }
  const result = [...fields];
  result[index] = { ...fields[index], children };
  return result;
}

/** Extend only this mod's metadata view. Never mutate vanilla or overwrite engine definitions. */
export function withModFields(metadata: AssetMetadata, anno: number, modIds: readonly string[]): AssetMetadata {
  const ids = new Set(modIds);
  const active = catalogs.filter(catalog => catalog.formatVersion === 1 && catalog.anno === anno
    && (Array.isArray(catalog.modId) ? catalog.modId : [catalog.modId]).some(id => ids.has(id)));
  if (!active.length) { return metadata; }
  const key = JSON.stringify([anno, ...active.map(catalog => catalog.modId)]);
  let cache = views.get(metadata);
  if (!cache) { cache = new Map(); views.set(metadata, cache); }
  const previous = cache.get(key);
  if (previous) { return previous; }
  const properties = new Map(metadata.properties);
  for (const catalog of active) {
    for (const property of catalog.properties ?? []) {
      if (!properties.has(property.name)) {
        properties.set(property.name, { ...property, fields: property.fields ?? [], modded: true });
      }
    }
    for (const extension of catalog.extensions ?? []) {
      const property = properties.get(extension.property);
      if (!property) { continue; }
      const fields = extend(property.fields, extension.path, extension.fields);
      if (fields !== property.fields) { properties.set(property.name, { ...property, fields }); }
    }
  }
  const result = { ...metadata, properties };
  cache.set(key, result);
  return result;
}
