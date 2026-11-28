import type { IAsset } from '../anno/xml';
import type { AssetMetadata, FieldDefinition } from './assetMetadataModel';

export interface ReferenceCandidates {
  compatible: IAsset[];
  uncertain: { asset: IAsset; reason: string }[];
  excludedCount: number;
}
interface Index {
  byTemplate: Map<string, IAsset[]>;
  templatesByProperty: Map<string, string[]>;
  extrasByProperty: Map<string, IAsset[]>;
  templateOf: Map<string, string | undefined>;
  modded: IAsset[];
  query: Map<string, ReferenceCandidates>;
  uncertainCapabilities: Set<string>;
}
const indexes = new WeakMap<Map<string, IAsset>, WeakMap<AssetMetadata, Index>>();
const split = (value?: string) => value?.split(';').map(name => name.trim()).filter(Boolean) ?? [];
const add = <T>(map: Map<string, T[]>, key: string, value: T) => { const values = map.get(key); if (values) { values.push(value); } else { map.set(key, [value]); } };
function indexFor(metadata: AssetMetadata, symbols: Map<string, IAsset>): Index {
  let sources = indexes.get(symbols);
  if (!sources) { sources = new WeakMap(); indexes.set(symbols, sources); }
  const known = sources.get(metadata);
  if (known) { return known; }
  const index: Index = { byTemplate: new Map(), templatesByProperty: new Map(), extrasByProperty: new Map(), templateOf: new Map(), modded: [], query: new Map(), uncertainCapabilities: new Set() };
  for (const template of metadata.templates.values()) { for (const property of template.properties) { add(index.templatesByProperty, property, template.name); } }
  const resolveTemplate = (guid: string, seen = new Set<string>()): string | undefined => {
    if (index.templateOf.has(guid)) { return index.templateOf.get(guid); }
    if (seen.has(guid)) { return undefined; }
    seen.add(guid);
    const asset = symbols.get(guid);
    const name = asset?.template || (asset?.baseAsset ? resolveTemplate(asset.baseAsset, seen) : undefined);
    index.templateOf.set(guid, name);
    return name;
  };
  for (const asset of symbols.values()) {
    const name = resolveTemplate(asset.guid);
    if (name) { add(index.byTemplate, name, asset); }
    const template = metadata.templates.get(name ?? '');

    // Template membership is shared by every asset of that template. Only
    // extra/inherited capabilities need an asset-level inverted index.
    const seen = new Set<string>();
    for (let current: IAsset | undefined = asset; current && !seen.has(current.guid); current = current.baseAsset ? symbols.get(current.baseAsset) : undefined) {
      seen.add(current.guid);
      if (current.capabilitiesUncertain) { index.uncertainCapabilities.add(asset.guid); }
      const inherited = current === asset ? [] : metadata.templates.get(resolveTemplate(current.guid) ?? '')?.properties ?? [];
      for (const property of [...(current.properties ?? []), ...inherited]) { if (!template?.properties.includes(property)) { add(index.extrasByProperty, property, asset); } }
    }
    if (template?.modded || !template && !!(name || asset.modName)) { index.modded.push(asset); }
  }
  sources.set(metadata, index);
  return index;
}

/** Filter candidates before creating completion items; source and metadata identities cache the indexes. */
export function getReferenceCandidates(metadata: AssetMetadata, symbols: Map<string, IAsset>, field: FieldDefinition,
  options: { all?: boolean } = {}): ReferenceCandidates {
  if (options.all) { return { compatible: [...symbols.values()], uncertain: [], excludedCount: 0 }; }
  const index = indexFor(metadata, symbols);
  const needed = split(field.neededProperty);
  // Text is a declared reference type rather than an unrestricted Asset field.
  if (!needed.length && field.dataType === 'Text' && metadata.properties.has('Text')) { needed.push('Text'); }
  const allowed = field.allowedTemplates ?? [];
  const allowedProperties = field.allowedProperties ?? [];
  if (!needed.length && !allowed.length && !allowedProperties.length) { return { compatible: [...symbols.values()], uncertain: [], excludedCount: 0 }; }
  const key = JSON.stringify([needed, allowed, allowedProperties]);
  const cached = index.query.get(key);
  if (cached) { return cached; }
  const candidates = new Set<IAsset>();
  const addProperty = (property: string) => {
    for (const template of index.templatesByProperty.get(property) ?? []) { for (const asset of index.byTemplate.get(template) ?? []) { candidates.add(asset); } }
    for (const asset of index.extrasByProperty.get(property) ?? []) { candidates.add(asset); }
  };
  if (needed.length) { needed.forEach(addProperty); }
  else { allowedProperties.forEach(addProperty); for (const template of allowed) { for (const asset of index.byTemplate.get(template) ?? []) { candidates.add(asset); } } }
  // Nominal lists cannot name new mod templates. Only known custom definitions
  // with a compatible property shape are eligible for the labelled fallback.
  if (allowed.length) { index.modded.forEach(asset => candidates.add(asset)); }
  type Match = { state: 'compatible' | 'uncertain' | 'excluded'; reason?: string };
  const capability = (asset: IAsset, property: string, serializedOnly = false, seen = new Set<string>()): boolean => {
    if (seen.has(asset.guid)) { return false; }
    seen.add(asset.guid);
    const template = metadata.templates.get(index.templateOf.get(asset.guid) ?? '');
    return !serializedOnly && (!!metadata.templates.get(asset.template ?? '')?.properties.includes(property) || !!template?.properties.includes(property))
      || !!asset.properties?.includes(property)
      || !!asset.baseAsset && !!symbols.get(asset.baseAsset) && capability(symbols.get(asset.baseAsset)!, property, serializedOnly, seen);
  };
  const match = (asset: IAsset): Match => {
    const template = metadata.templates.get(index.templateOf.get(asset.guid) ?? '');
    const propertyMatch = !needed.length || needed.some(property => capability(asset, property));
    const nominalMatch = !allowed.length && !allowedProperties.length || allowed.includes(index.templateOf.get(asset.guid) ?? '')
      || allowedProperties.some(property => capability(asset, property));
    // A missing capability never becomes a match just because its source is
    // uncertain. Explicit all-assets search remains available for those assets.
    if (!propertyMatch) { return { state: 'excluded' }; }
    const customTemplate = !!template?.modded || !template && !!(index.templateOf.get(asset.guid) || asset.modName);
    const nominalFallback = !nominalMatch && customTemplate && allowed.some(name => {
      const properties = metadata.templates.get(name)?.properties.filter(property => property !== 'Standard') ?? [];
      return properties.length > 0 && properties.every(property => capability(asset, property));
    });
    if (!nominalMatch && !nominalFallback) { return { state: 'excluded' }; }
    if (index.uncertainCapabilities.has(asset.guid)) {
      return { state: 'uncertain', reason: 'A mod patch may change this asset’s properties, template, or base' };
    }
    const stablePropertyMatch = !needed.length || needed.some(property => capability(asset, property, true));
    const stableNominalMatch = !allowed.length && !allowedProperties.length || allowed.includes(index.templateOf.get(asset.guid) ?? '')
      || allowedProperties.some(property => capability(asset, property, true));
    if (metadata.templatesUncertain && (!stablePropertyMatch || !stableNominalMatch || nominalFallback)) {
      return { state: 'uncertain', reason: 'Matching template properties are provisional because mod-template changes could not be evaluated' };
    }
    if (nominalFallback) {
      return { state: 'uncertain', reason: 'Mod-template properties match an allowed template; nominal compatibility cannot be proven' };
    }
    return { state: 'compatible' };
  };
  const result: ReferenceCandidates = { compatible: [], uncertain: [], excludedCount: 0 };
  for (const asset of candidates) {
    const classification = match(asset);
    if (classification.state === 'compatible') { result.compatible.push(asset); }
    else if (classification.state === 'uncertain') { result.uncertain.push({ asset, reason: classification.reason! }); }
  }
  result.excludedCount = symbols.size - result.compatible.length - result.uncertain.length;
  index.query.set(key, result);
  return result;
}
