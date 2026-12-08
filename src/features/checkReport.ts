import type { CheckReport } from '../tools/check';

/** Group identical informational skips while preserving every warning/error location. */
export function checkReportLines(report: CheckReport): string[] {
  const lines: string[] = [];
  const info = new Map<string, { first: CheckReport['diagnostics'][number]; files: Set<string> }>();
  const line = (item: CheckReport['diagnostics'][number]) => `${item.file}:${item.line}: [${item.severity}] ${item.code}: ${item.message}`;
  for (const item of report.diagnostics) {
    if (item.severity !== 'info') { lines.push(line(item)); continue; }
    const key = JSON.stringify([item.code, item.message]);
    const group = info.get(key) ?? { first: item, files: new Set<string>() };
    group.files.add(item.file); info.set(key, group);
  }
  for (const { first, files } of info.values()) {
    lines.push(files.size === 1 ? line(first)
      : `[info] ${first.code}: ${first.message} (${files.size} files; first: ${first.file}:${first.line})`);
  }
  return lines;
}

export function checkReportSummary(report: CheckReport): string {
  const { errors, warnings, complete, operationalError } = report.summary;
  const status = operationalError ? ' failed' : complete ? '' : ' incomplete';
  return `Mod check${status}: ${errors} error(s), ${warnings} warning(s).`;
}
