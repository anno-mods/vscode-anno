import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomBytes } from 'crypto';
import { anno1800Archives, archiveSignature } from '../data/rdaIndex';
import { resolveTool, runToolSync, Tool } from './runtime';
import { scheduleGameDataCacheMaintenance, touchGameFileCache } from '../data/gameDataCache';

interface Capabilities { available: boolean; }
const capabilities = new Map<string, Capabilities>();
export function gameDataTool(version: number): Tool {
  if (version !== 7 && version !== 8) { throw new Error(`Unsupported game version: ${version}`); }
  return 'annomod';
}

function readCapabilities(external: string, version: number): Capabilities {
  try {
    const tool = gameDataTool(version), command = resolveTool(external, tool), stat = fs.statSync(command.file);
    const key = JSON.stringify([command.file, stat.size, stat.mtimeMs]);
    const previous = capabilities.get(key);
    if (previous) { return previous; }
    let result: Capabilities = { available: false };
    try {
      const data = JSON.parse(runToolSync(external, tool, ['--capabilities'], { encoding: 'utf8', stdio: 'pipe', timeout: 5000 }));
      result = { available: Boolean(data.tool === 'annomod' && data.gameDataVersion === 2 && data.games?.['1800'] && data.games?.['117']) };
    } catch { /* Missing or invalid capability response. */ }
    capabilities.set(key, result);
    return result;
  } catch { return { available: false }; }
}

/** Check the database/read protocol supported by the packaged tool. */
export function nativeGameDataAvailable(external: string, version: number): boolean { return readCapabilities(external, version).available; }

export function requireNativeGameData(external: string, version: number): void {
  if (!nativeGameDataAvailable(external, version)) {
    throw new Error(`${gameDataTool(version)} requires an update for archive access. Install or rebuild the current annomod executable.`);
  }
}

/** Share an atomic on-disk cache between sync callers and background workers.
 * Stream binary stdout to disk instead of buffering large game files in Node.
 */
export function readGameFileSync(external: string, version: number, source: string, relative: string, storage: string): string {
  relative = relative.replace(/\\/g, '/');
  if (!relative || relative.startsWith('/') || relative.includes(':') || relative.includes('\0') || relative.split('/').includes('..')) {
    throw new Error('Invalid game data path');
  }
  requireNativeGameData(external, version);
  const identity = createHash('sha256').update(JSON.stringify([version, anno1800Archives(source).map(archiveSignature)])).digest('hex').slice(0, 24);
  const directory = path.join(storage, 'game-files', identity);
  const target = path.join(directory, relative);
  if (fs.existsSync(target)) {
    touchGameFileCache(directory, version, source);
    scheduleGameDataCacheMaintenance(storage);
    return target;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // Protect this generation while a potentially long native extraction is running.
  const now = new Date();
  try { fs.utimesSync(directory, now, now); } catch { /* Optional eviction bookkeeping. */ }
  const staging = target + '.' + randomBytes(8).toString('hex') + '.tmp';
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(staging, 'wx');
    runToolSync(external, gameDataTool(version), ['read', '--source', source, relative],
      { stdio: ['ignore', descriptor, 'pipe'], timeout: 120000, maxBuffer: 10 * 1024 * 1024 });
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(staging, target);
  } finally {
    if (descriptor !== undefined) { fs.closeSync(descriptor); }
    try { fs.unlinkSync(staging); } catch { /* Already renamed or not created. */ }
  }
  touchGameFileCache(directory, version, source);
  scheduleGameDataCacheMaintenance(storage);
  return target;
}
