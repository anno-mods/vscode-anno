import * as fs from 'fs';
import { GameTarget, nativeGameArgument } from './gameTarget';
import * as path from 'path';
import { anno1800Archives, archiveSignature } from '../data/rdaIndex';
import { resolveTool, runToolSync, Tool } from './runtime';
import { GameVersion, gameSettingsId } from '../anno/gameVersion';

interface Capabilities { available: boolean; }
const capabilities = new Map<string, Capabilities>();
export function gameDataTool(version: number): Tool {
  if (version !== 5 && version !== 7 && version !== 8) { throw new Error(`Unsupported game version: ${version}`); }
  return 'annomod';
}

function readCapabilities(external: string, version: number): Capabilities {
  try {
    const tool = gameDataTool(version), command = resolveTool(external, tool), stat = fs.statSync(command.file);
    const key = JSON.stringify([command.file, stat.size, stat.mtimeMs, version]);
    const previous = capabilities.get(key);
    if (previous) { return previous; }
    let result: Capabilities = { available: false };
    try {
      const data = JSON.parse(runToolSync(external, tool, ['--capabilities'], { encoding: 'utf8', stdio: 'pipe', timeout: 5000 }));
      result = { available: Boolean(data.tool === 'annomod' && data.gameDataVersion === 2 && data.targetVersion >= 1
        && data.games?.['1800'] && data.games?.['117'] && (version !== 5
          || ['patch', 'diff', 'show'].every(command => data.games?.[nativeGameArgument(version)]?.commands?.includes(command)))) };
    } catch { /* Missing or invalid capability response. */ }
    capabilities.set(key, result);
    return result;
  } catch { return { available: false }; }
}

/** Check the database/read protocol supported by the packaged tool. */
export function nativeGameDataAvailable(external: string, version: number): boolean { return readCapabilities(external, version).available; }

export function requireNativeGameData(external: string, version: number): void {
  if (!nativeGameDataAvailable(external, version)) {
    throw new Error(`${gameDataTool(version)} requires an update for game-data access. Install or rebuild the current annomod executable.`);
  }
}

/** Reject invalid configuration before starting native tools or background workers. */
export function requireGameDataSource(source: string, version: number): void {
  const setting = `anno.${gameSettingsId(version as GameVersion)}.gamePath`;
  let status: fs.Stats | undefined;
  try { if (typeof source === 'string' && source.trim()) { status = fs.statSync(source); } }
  catch { /* Report the setting, without echoing potentially large pasted content. */ }
  if (!status || !status.isDirectory() && !status.isFile()) {
    throw new Error(`Invalid ${setting}: the path does not exist or cannot be accessed. Select your game installation, RDA archive, or extracted game data.`);
  }
}

/** Read archive bytes into memory; raw game files are never cached on disk. */
export function readGameFileSync(external: string, version: number, source: string, relative: string): Buffer {
  relative = relative.replace(/\\/g, '/');
  validateGamePath(relative);
  requireGameDataSource(source, version);
  requireNativeGameData(external, version);
  return runToolSync(external, gameDataTool(version), ['read', '--source', source, relative],
    { stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 1024 * 1024 * 1024 });
}

function validateGamePath(relative: string): void {
  if (!relative || relative.startsWith('/') || relative.includes(':') || relative.includes('\0') || relative.split('/').includes('..')) {
    throw new Error('Invalid game data path');
  }
}

const references = new Map<string, GameTarget>();
/** Resolve an archive member without extracting its payload. */
export function resolveGameTarget(external: string, version: number, source: string, relative: string): GameTarget {
  relative = relative.replace(/\\/g, '/');
  validateGamePath(relative);
  requireGameDataSource(source, version);
  requireNativeGameData(external, version);
  const key = JSON.stringify([version, path.resolve(source), relative, anno1800Archives(source).map(archiveSignature)]);
  const previous = references.get(key);
  if (previous) { return previous; }
  const files: { path: string }[] = JSON.parse(runToolSync(external, gameDataTool(version),
    ['list', '--source', source, '--filter', relative, '--json'], { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 }));
  const selected = files.find(file => file.path.replace(/\\/g, '/').toLowerCase() === relative.toLowerCase());
  if (!selected) { throw new Error(`Game data does not contain ${relative}`); }
  const target = { source: path.resolve(source), path: selected.path };
  references.set(key, target);
  if (references.size > 64) { references.delete(references.keys().next().value!); }
  return target;
}
