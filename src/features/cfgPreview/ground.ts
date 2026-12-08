import { XmlDocument } from 'xmldoc';

/** Preserve polygon outlines, but order the four unordered corners in legacy IFOs. */
export function constructionOutlines(content: string): number[][][] {
  return new XmlDocument(content).childrenNamed('BuildBlocker').map(blocker => {
    const points = blocker.childrenNamed('Position').map(p => [Number(p.childNamed('xf')?.val), Number(p.childNamed('zf')?.val)])
      .filter(p => p.every(Number.isFinite));
    const unique = [...new Map(points.map(p => [p.join(','), p])).values()];
    if (unique.length === 4 && new Set(unique.map(p => p[0])).size === 2 && new Set(unique.map(p => p[1])).size === 2) {
      const x = unique.reduce((sum, p) => sum + p[0], 0) / 4, z = unique.reduce((sum, p) => sum + p[1], 0) / 4;
      unique.sort((a, b) => Math.atan2(a[1] - z, a[0] - x) - Math.atan2(b[1] - z, b[0] - x));
    }
    return unique;
  }).filter(points => points.length >= 3);
}
