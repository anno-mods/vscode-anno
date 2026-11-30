import * as path from 'path';
import { BuildCancellation, runNativeBuild } from './tools/build';

/** Deprecated npm entry point. Pipelines should download annomod-tools directly. */
async function main() {
  console.warn('buildMod is deprecated; use annomod build from the native build-tools release.');
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Provide a mod folder, modinfo.json/jsonc, or a quoted glob.');
    process.exitCode = 1;
    return;
  }
  const external = path.resolve(__dirname, '../external');
  const listeners = new Set<() => void>();
  let cancelled = false;
  const cancel = (code: number) => {
    cancelled = true; process.exitCode = code;
    listeners.forEach(listener => listener());
  };
  const interrupt = () => cancel(130), terminate = () => cancel(143);
  const cancellation: BuildCancellation = {
    get isCancellationRequested() { return cancelled; },
    onCancellationRequested(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener); } }; }
  };
  process.once('SIGINT', interrupt); process.once('SIGTERM', terminate);
  try {
    const success = await runNativeBuild(external, args, console, cancellation);
    if (success) { process.exitCode = 0; }
    else if (!cancelled) { process.exitCode = 1; }
  } finally {
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
