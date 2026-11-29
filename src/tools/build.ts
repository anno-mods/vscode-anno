import * as childProcess from 'child_process';
import { StringDecoder } from 'string_decoder';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ILogger } from '../builder/Converter';
import { resolveTool, runTool } from './runtime';

export interface BuildCancellation {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => void): { dispose(): void };
}
export interface BuildOptions {
  output: string;
  annoRda?: string;
  refreshAssets?: boolean;
  cancellation?: BuildCancellation;
}

/** Probe the build protocol, rather than guessing compatibility from a release name. */
export async function requireNativeBuild(external: string): Promise<void> {
  const capabilities = JSON.parse(await runTool(external, 'annomod', ['--capabilities'], { timeout: 5000 }));
  if (capabilities.tool !== 'annomod' || capabilities.buildVersion !== 1 || !capabilities.commands?.includes('build')) {
    throw new Error('annomod needs an update for native mod builds (buildVersion: 1). Install the current build-tools bundle.');
  }
}

/** Stream a native build without blocking the editor or buffering model-conversion logs. */
export async function runNativeBuild(external: string, args: string[], logger: ILogger, cancellation?: BuildCancellation): Promise<boolean> {
  let temporary: string | undefined;
  let cancelRequested = false;
  try {
    if (cancellation?.isCancellationRequested) { logger.warn('Build cancelled.'); return false; }
    await requireNativeBuild(external);
    if (cancellation?.isCancellationRequested) { logger.warn('Build cancelled.'); return false; }
    const command = resolveTool(external, 'annomod');
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'annomod-build-'));
    const cancelFile = path.join(temporary, 'cancel');
    await new Promise<void>((resolve, reject) => {
      const child = childProcess.spawn(command.file, [...command.args, 'build', '--cancel-file', cancelFile, ...args], {
        windowsHide: true, detached: true, stdio: ['ignore', 'pipe', 'pipe']
      });
      let subscription: { dispose(): void } | undefined;
      const stream = (input: NodeJS.ReadableStream | null, write: (line: string) => void) => {
        const decoder = new StringDecoder('utf8');
        let pending = '';
        const consume = (text: string) => {
          pending += text;
          const lines = pending.split(/\r?\n/);
          pending = lines.pop()!;
          lines.forEach(line => write(line));
        };
        input?.on('data', (chunk: Buffer) => consume(decoder.write(chunk)));
        return () => { consume(decoder.end()); if (pending) { write(pending); pending = ''; } };
      };
      const flushOut = stream(child.stdout, line => logger.log(line));
      const flushError = stream(child.stderr, line => logger.error(line));
      const cancel = () => {
        if (cancelRequested) { return; }
        try {
          fs.writeFileSync(cancelFile, 'cancel\n', { flag: 'wx' });
          cancelRequested = true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') { cancelRequested = true; }
          else { logger.error(`Could not request build cancellation; the build is still running: ${String(error)}`); }
        }
      };
      subscription = cancellation?.onCancellationRequested(cancel);
      if (cancellation?.isCancellationRequested) { cancel(); }
      child.once('error', error => { subscription?.dispose(); reject(error); });
      child.once('close', (code, signal) => {
        subscription?.dispose(); flushOut(); flushError();
        if (code !== 0 && cancelRequested) { reject(new Error('Build cancelled.')); }
        else if (code !== 0) { reject(new Error(`annomod build failed (${signal || `exit ${code}`}).`)); }
        else {
          if (cancelRequested) { logger.log('Build finished before cancellation.'); }
          resolve();
        }
      });
    });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (cancelRequested || (!temporary && cancellation?.isCancellationRequested)) { logger.warn('Build cancelled.'); }
    else { logger.error(message); }
    return false;
  } finally {
    if (temporary) {
      try { fs.rmSync(temporary, { recursive: true, force: true }); }
      catch (error) { logger.warn(`Could not remove build cancellation files: ${String(error)}`); }
    }
  }
}

export function buildMods(external: string, inputs: string[], options: BuildOptions, logger: ILogger): Promise<boolean> {
  const args = [...inputs, '--output', options.output];
  if (options.annoRda) { args.push('--anno-rda', options.annoRda); }
  if (options.refreshAssets) { args.push('--refresh-assets'); }
  return runNativeBuild(external, args, logger, options.cancellation);
}
