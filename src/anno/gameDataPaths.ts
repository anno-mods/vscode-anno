import { GameVersion } from './gameVersion';

export function gameDataPaths(version: number) {
  const base = version === GameVersion.Anno5 ? 'data/config/game'
    : version === GameVersion.Anno8 ? 'data/base/config/export' : 'data/config/export/main/asset';
  const gui = version === GameVersion.Anno8 ? 'data/base/config/gui' : 'data/config/gui';
  return {
    assets: `${base}/assets.xml`,
    templates: `${base}/templates.xml`,
    properties: `${base}/${version === GameVersion.Anno5 ? 'properties.xml' : version === GameVersion.Anno8 ? 'properties-meta.xml' : 'properties-toolone.xml'}`,
    defaults: `${base}/properties.xml`,
    datasets: version === GameVersion.Anno8 ? 'data/base/config/game/datasets.xml' : `${base}/datasets.xml`,
    texts: version === GameVersion.Anno5 ? 'data/loca/eng/txt' : `${gui}/texts_english.xml`
  };
}
