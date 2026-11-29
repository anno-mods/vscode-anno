import type { IAsset } from '../anno/xml';

/** Worker-side baseline preparation for native databases and partial extracted sources.
 * New xmltest databases already contain resolved templates, including unresolved cycles.
 */
export function prepareVanillaAssets(assets: IAsset[], alreadyResolved = false): void {
  if (!alreadyResolved) {
    const byGuid = new Map(assets.map(asset => [asset.guid, asset]));
    const finished = new Set<string>();
    for (const asset of assets) {
      const chain: IAsset[] = [], seen = new Set<string>();
      let current: IAsset | undefined = asset, template: string | undefined;
      while (current && !seen.has(current.guid)) {
        if (finished.has(current.guid)) { template = current.template; break; }
        seen.add(current.guid); chain.push(current);
        if (current.template) { template = current.template; break; }
        current = current.baseAsset ? byGuid.get(current.baseAsset) : undefined;
      }
      for (const inherited of chain) {
        if (template) { inherited.template = template; }
        finished.add(inherited.guid);
      }
    }
  }
  for (const asset of assets) {
    asset.templateResolved = true;
  }
}
