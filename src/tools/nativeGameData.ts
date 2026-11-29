import * as fs from 'fs';
import { resolveTool, runToolSync, Tool } from './runtime';

interface Capabilities { available: boolean; }
const capabilities = new Map<string, Capabilities>();
export function gameDataTool(version: number): Tool { return version === 8 ? 'xmltest117' : 'xmltest1800'; }

function readCapabilities(external: string, version: number): Capabilities {
  try {
    const tool = gameDataTool(version), command = resolveTool(external, tool), stat = fs.statSync(command.file);
    const key = JSON.stringify([command.file, stat.size, stat.mtimeMs]);
    const previous = capabilities.get(key);
    if (previous) { return previous; }
    let result: Capabilities = { available: false };
    try {
      const data = JSON.parse(runToolSync(external, tool, ['--capabilities'], { encoding: 'utf8', stdio: 'pipe', timeout: 5000 }));
      result = { available: data.gameDataVersion === 1 || data.gameDataVersion === 2 };
    } catch { /* Legacy xmltest has no capability endpoint. */ }
    capabilities.set(key, result);
    return result;
  } catch { return { available: false }; }
}

/** Old packaged executables keep using the combined JS/RdaConsole reader until rebuilt. */
export function nativeGameDataAvailable(external: string, version: number): boolean { return readCapabilities(external, version).available; }
