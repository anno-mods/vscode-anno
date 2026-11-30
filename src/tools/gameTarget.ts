/** A native target can be a local file or a member of an RDA/game-data source. */
export type GameTarget = string | { source: string; path: string };

export function gameTargetArguments(target: GameTarget): string[] {
  return typeof target === 'string' ? [target] : [target.path, '--source', target.source];
}
export function describeGameTarget(target: GameTarget): string {
  return typeof target === 'string' ? target : `${target.source}:${target.path}`;
}
