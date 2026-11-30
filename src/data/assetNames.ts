import type { IAsset } from '../anno/xml';

export const maxEnglishNameLength = 80;

/** Keep overflow plus a possible separating space, including across SAX chunks. */
export function appendEnglishName(prefix: string, text: string): string {
  let length = Array.from(prefix).length;
  if (length >= maxEnglishNameLength + 2) { return prefix; }
  let result = prefix, space = prefix.endsWith(' ');
  for (const character of text) {
    const whitespace = /\s/u.test(character);
    if (whitespace && (!length || space)) { continue; }
    result += whitespace ? ' ' : character;
    space = whitespace;
    if (++length >= maxEnglishNameLength + 2) { break; }
  }
  return result;
}

export function boundedEnglishName(text: string): string | undefined {
  const characters = Array.from(appendEnglishName('', text).trim());
  return characters.length > maxEnglishNameLength
    ? characters.slice(0, maxEnglishNameLength - 1).join('').trimEnd() + '…' : characters.join('') || undefined;
}

export function hasDisplayName(asset: IAsset): boolean {
  return asset.template !== 'Text' && asset.template !== 'NoLocaText' && !asset.template?.startsWith('Audio');
}

/** Preserve identifiers and internal names for text/audio, without retaining their content. */
export function prepareEnglishNames(assets: IAsset[], texts?: Record<string, unknown>): void {
  for (const asset of assets) {
    const text = texts?.[asset.guid];
    const english = hasDisplayName(asset) ? boundedEnglishName(typeof text === 'string' && text.trim() ? text : asset.english ?? '') : undefined;
    if (english) { asset.english = english; } else { delete asset.english; }
  }
}
