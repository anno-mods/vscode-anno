import { runTool, ToolCancellation } from './runtime';

export interface CheckDiagnostic {
  code: string;
  severity: 'error' | 'warning' | 'info';
  file: string;
  line: number;
  message: string;
  details?: string;
}

export interface CheckReport {
  formatVersion: number;
  diagnostics: CheckDiagnostic[];
  summary: { errors: number; warnings: number; complete: boolean; operationalError: boolean };
}

export interface CheckOptions {
  game: string;
  rda?: string;
  mods?: string[];
  noGuidRanges?: boolean;
}

export function parseCheckReport(output: string): CheckReport {
  const report = JSON.parse(output) as CheckReport;
  if (report?.formatVersion !== 1 || !Array.isArray(report.diagnostics) ||
    typeof report.summary?.errors !== 'number' || typeof report.summary.warnings !== 'number' ||
    typeof report.summary.complete !== 'boolean' || typeof report.summary.operationalError !== 'boolean' ||
    report.diagnostics.some(item => !item || typeof item.file !== 'string' || typeof item.code !== 'string' ||
      typeof item.message !== 'string' || !Number.isSafeInteger(item.line) || item.line < 0 ||
      !['error', 'warning', 'info'].includes(item.severity))) {
    throw new Error('Unsupported Annomod CLI check report. Update the native tools.');
  }
  return report;
}

/** Check failures still carry a usable report; process failures do not. */
export async function checkMod(external: string, root: string, options: CheckOptions,
  cancellation?: ToolCancellation): Promise<CheckReport> {
  const capabilities = JSON.parse(await runTool(external, 'annomod', ['--capabilities'], { timeout: 5000 }, cancellation));
  if (capabilities.tool !== 'annomod' || capabilities.checkVersion !== 1 || !capabilities.commands?.includes('check')) {
    throw new Error('Annomod CLI needs an update for mod checks. Install the current build-tools bundle.');
  }
  const args = ['check', '--json', '--game', options.game];
  if (options.rda) { args.push('--rda', options.rda); }
  for (const folder of new Set(options.mods)) { args.push('--mods', folder); }
  if (options.noGuidRanges) { args.push('--no-guidranges'); }
  args.push('--', root);
  let output: string;
  try {
    output = await runTool(external, 'annomod', args, { maxBuffer: 50 * 1024 * 1024 }, cancellation);
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    if (cancellation?.isCancellationRequested || ![1, 2].includes(failure.code!) || !failure.stdout?.trim()) { throw error; }
    output = failure.stdout;
  }
  return parseCheckReport(output);
}
