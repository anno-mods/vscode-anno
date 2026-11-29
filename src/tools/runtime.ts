import * as child from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

export const tools = {
  annomod: { windows: 'annomod.exe', native: 'annomod' },
  annotex: { windows: 'annotex.exe', native: 'annotex' },
  texconv: { windows: 'texconv.exe', native: 'texconv' },
  rdm: { windows: 'rdm4-bin.exe', native: 'rdm4-bin' }
};
export type Tool = keyof typeof tools;
export interface ToolCommand { file: string; args: string[]; }

function executable(file: string, platform: string) {
  try {
    if (!fs.statSync(file).isFile()) { return false; }
    fs.accessSync(file, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch { return false; }
}

export function resolveTool(root: string, tool: Tool, platform = process.platform, arch = process.arch): ToolCommand {
  const info = tools[tool];
  if (platform === 'win32') {
    const file = path.join(root, info.windows);
    if (executable(file, platform)) { return { file, args: [] }; }
  }
  for (const file of [path.join(root, 'bin', `${platform}-${arch}`, info.native + (platform === 'win32' ? '.exe' : '')),
    path.join(root, info.native + (platform === 'win32' ? '.exe' : ''))]) {
    if (executable(file, platform)) { return { file, args: [] }; }
  }
  throw new Error(`${info.native} is not installed for ${platform}-${arch}. See docs/platforms.md for native tool setup.`);
}

export function toolAvailable(root: string, tool: Tool): boolean {
  try { resolveTool(root, tool); return true; } catch { return false; }
}

export function runToolSync(root: string, tool: Tool, args: string[], options: child.ExecFileSyncOptionsWithStringEncoding): string;
export function runToolSync(root: string, tool: Tool, args: string[], options?: child.ExecFileSyncOptionsWithBufferEncoding): Buffer;
export function runToolSync(root: string, tool: Tool, args: string[], options?: child.ExecFileSyncOptions): string | Buffer;
export function runToolSync(root: string, tool: Tool, args: string[], options?: child.ExecFileSyncOptions): string | Buffer {
  const command = resolveTool(root, tool);
  return child.execFileSync(command.file, [...command.args, ...args], options);
}

/** Native process execution that leaves the extension host event loop free. */
export function runTool(root: string, tool: Tool, args: string[], options: child.ExecFileOptions & { input?: string; encoding?: string } = {}): Promise<string> {
  const command = resolveTool(root, tool);
  return new Promise((resolve, reject) => {
    const process = child.execFile(command.file, [...command.args, ...args], { ...options, encoding: 'utf8' }, (error, stdout) => {
      if (error) { reject(error); }
      else { resolve(String(stdout)); }
    });
    process.stdin?.on('error', () => { /* The process callback reports early exit or failure. */ });
    process.stdin?.end(options.input);
  });
}
