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

export function runToolSync(root: string, tool: Tool, args: string[], options: child.ExecFileSyncOptionsWithStringEncoding & { includeStderr?: boolean }): string;
export function runToolSync(root: string, tool: Tool, args: string[], options?: Omit<child.ExecFileSyncOptions, 'encoding'> & { encoding?: undefined }): Buffer;
export function runToolSync(root: string, tool: Tool, args: string[], options?: child.ExecFileSyncOptions): string | Buffer;
export function runToolSync(root: string, tool: Tool, args: string[], options?: child.ExecFileSyncOptions & { includeStderr?: boolean }): string | Buffer {
  const command = resolveTool(root, tool);
  const { includeStderr, ...execOptions } = options ?? {};
  if (!includeStderr) { return child.execFileSync(command.file, [...command.args, ...args], execOptions); }
  const result = child.spawnSync(command.file, [...command.args, ...args], { ...execOptions, stdio: 'pipe' });
  const output = diagnosticOutput(result.stdout, result.stderr);
  if (result.error || result.status !== 0) {
    throw Object.assign(result.error ?? new Error(`Command failed: ${command.file} ${args.join(' ')}\n${result.stderr ?? ''}`),
      { stdout: output, stderr: String(result.stderr ?? ''), status: result.status, signal: result.signal });
  }
  return output;
}

function diagnosticOutput(stdout: string | Buffer | null, stderr: string | Buffer | null): string {
  return [stdout, stderr].filter(value => value !== null && value.length > 0).map(String).join('\n');
}

export interface ToolCancellation {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}

/** Native process execution that leaves the extension host event loop free. */
export function runTool(root: string, tool: Tool, args: string[],
  options: child.ExecFileOptions & { input?: string; encoding?: string; includeStderr?: boolean } = {}, cancellation?: ToolCancellation): Promise<string> {
  if (cancellation?.isCancellationRequested) { return Promise.reject(new Error('Native operation cancelled.')); }
  const command = resolveTool(root, tool);
  const { input, includeStderr, ...execOptions } = options;
  return new Promise((resolve, reject) => {
    let subscription: { dispose(): void } | undefined;
    const process = child.execFile(command.file, [...command.args, ...args], { ...execOptions, encoding: 'utf8' }, (error, stdout, stderr) => {
      subscription?.dispose();
      const output = includeStderr ? diagnosticOutput(stdout, stderr) : String(stdout);
      if (error) { reject(Object.assign(error, { stdout: output, stderr: String(stderr) })); }
      else { resolve(output); }
    });
    const cancel = () => { process.kill('SIGKILL'); };
    subscription = cancellation?.onCancellationRequested(cancel);
    if (cancellation?.isCancellationRequested) { cancel(); }
    process.stdin?.on('error', () => { /* The process callback reports early exit or failure. */ });
    process.stdin?.end(input);
  });
}
