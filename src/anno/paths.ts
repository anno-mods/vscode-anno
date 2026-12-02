import * as fs from 'fs';
import * as path from 'path';
import { GameVersion } from './gameVersion';

export function isExtractedAnno117Path(folder: string): boolean {
  return fs.existsSync(path.join(folder, 'data', 'base', 'config', 'export', 'assets.xml'));
}

export function isAnno117ArchivePath(folder: string): boolean {
  return fs.existsSync(path.join(folder, 'maindata', 'config.rda'));
}

export function isAnno117Installation(folder: string): boolean {
  return isAnno117ArchivePath(folder)
    && ['Anno117.exe', 'Anno8.exe'].some(file => fs.existsSync(path.join(folder, 'Bin', 'Win64', file)));
}

/** Game paths are relative names; accept either separator independently of the host OS. */
export function patchPathWarning(filename: string, version: GameVersion): string | undefined {
  const file = filename.replace(/\\/g, '/');
  const basename = path.posix.basename(file);
  const matches = (expected: string) => file === expected || file.endsWith('/' + expected);
  if (![GameVersion.Anno5, GameVersion.Anno7, GameVersion.Anno8].includes(version)) { return undefined; }
  const assets = version === GameVersion.Anno5 ? 'data/config/game' : version === GameVersion.Anno8 ? 'data/base/config/export' : 'data/config/export/main/asset';
  const texts = version === GameVersion.Anno8 ? 'data/base/config/gui' : 'data/config/gui';
  if (basename === 'assets.xml' && !matches(assets + '/assets.xml')) {
    return `Incorrect path for 'assets.xml'. Expected '${assets}/assets.xml' as the file path.`;
  }
  if (basename.startsWith('texts_') && basename.endsWith('.xml') && !matches(texts + '/' + basename)) {
    return `Incorrect path for '${basename}'. Expected '${texts}/${basename}' as the file path.`;
  }
  return undefined;
}
