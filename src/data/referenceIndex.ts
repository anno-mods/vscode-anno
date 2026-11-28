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
  uncertain: IAsset[];
  pools: Set<IAsset>;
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
  const index: Index = { byTemplate: new Map(), templatesByProperty: new Map(), extrasByProperty: new Map(), templateOf: new Map(), uncertain: [], pools: new Set(), query: new Map(), uncertainCapabilities: new Set() };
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

    if (asset.poolTargets !== undefined || /pool/i.test(name ?? '') || asset.properties?.some(property => /pool/i.test(property))) { index.pools.add(asset); }
    // Template membership is shared by every asset of that template. Only
    // extra/inherited capabilities need an asset-level inverted index.
    const seen = new Set<string>();
    for (let current: IAsset | undefined = asset; current && !seen.has(current.guid); current = current.baseAsset ? symbols.get(current.baseAsset) : undefined) {
      seen.add(current.guid);
      if (current.capabilitiesUncertain || !!current.baseAsset && (!symbols.has(current.baseAsset) || seen.has(current.baseAsset))
        || !metadata.templates.has(resolveTemplate(current.guid) ?? '')) { index.uncertainCapabilities.add(asset.guid); }
      const inherited = current === asset ? [] : metadata.templates.get(resolveTemplate(current.guid) ?? '')?.properties ?? [];
      for (const property of [...(current.properties ?? []), ...inherited]) { if (!template?.properties.includes(property)) { add(index.extrasByProperty, property, asset); } }
    }
    if (!template || template.modded || index.uncertainCapabilities.has(asset.guid)) { index.uncertain.push(asset); }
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
  index.uncertain.forEach(asset => candidates.add(asset));
  index.pools.forEach(asset => candidates.add(asset));
  // An unevaluated template patch can add capabilities to any existing vanilla
  // template. Its former inverted memberships are not sufficient to exclude
  // assets. This broad fallback is only for an incomplete effective schema;
  // an individual unknown mod template still leaves unrelated vanilla hidden.
  if (metadata.templatesUncertain) { for (const asset of symbols.values()) { candidates.add(asset); } }
  type Match = { state: 'compatible' | 'uncertain' | 'excluded'; reason?: string };
  const memo = new Map<string, Match>();
  const capability = (asset: IAsset, property: string, seen = new Set<string>()): boolean => {
    if (seen.has(asset.guid)) { return false; }
    seen.add(asset.guid);
    const template = metadata.templates.get(index.templateOf.get(asset.guid) ?? '');
    return !!metadata.templates.get(asset.template ?? '')?.properties.includes(property) || !!template?.properties.includes(property) || !!asset.properties?.includes(property)
      || !!asset.baseAsset && !!symbols.get(asset.baseAsset) && capability(symbols.get(asset.baseAsset)!, property, seen);
  };
  const match = (asset: IAsset, visiting = new Set<string>()): Match => {
    const prior = memo.get(asset.guid);
    if (prior) { return prior; }
    if (visiting.has(asset.guid)) { return { state: 'uncertain', reason: 'Cyclic pool or base-asset reference' }; }
    visiting.add(asset.guid);
    const template = metadata.templates.get(index.templateOf.get(asset.guid) ?? '');
    const propertyMatch = !needed.length || needed.some(property => capability(asset, property));
    const nominalMatch = !allowed.length && !allowedProperties.length || allowed.includes(template?.name ?? '')
      || allowedProperties.some(property => capability(asset, property));
    let result: Match;
    if (index.uncertainCapabilities.has(asset.guid)) { result = { state: 'uncertain', reason: 'A mod patch or unresolved base may change this asset’s properties' }; }
    else if (metadata.templatesUncertain) { result = { state: 'uncertain', reason: 'Effective mod-template properties could not be evaluated' }; }
    else if (propertyMatch && nominalMatch) { result = { state: 'compatible' }; }
    else if (index.pools.has(asset) && (asset.poolTargetsUncertain || asset.baseAsset)) { result = { state: 'uncertain', reason: 'Pool contains dynamic or inherited targets' }; }
    else if (asset.poolTargets?.length) {
      const targets = asset.poolTargets.map(guid => symbols.get(guid));
      const states = targets.map(target => target ? match(target, new Set(visiting)).state : 'uncertain');
      result = states.every(state => state === 'compatible') ? { state: 'compatible' }
        : states.every(state => state === 'excluded') ? { state: 'excluded' }
          : { state: 'uncertain', reason: 'Pool contains mixed or unresolved reference targets' };
    } else if (!template || template.modded && !nominalMatch) {
      result = { state: 'uncertain', reason: !template ? 'Unknown or mod-defined template' : 'Mod-template compatibility cannot be proven for this restriction' };
    } else if (index.pools.has(asset) && asset.poolTargets === undefined) {
      result = { state: 'uncertain', reason: 'Pool or indirect reference targets are not known' };
    } else { result = { state: 'excluded' }; }
    memo.set(asset.guid, result);
    return result;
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
