import * as assert from 'assert';
import { errorMessage } from '../../utils/errors';
import { checkReportLines, checkReportSummary } from '../../features/checkReport';
import type { CheckReport } from '../../tools/check';

suite('readable background and mod-check logs', () => {
  test('native failures show stderr instead of command dumps or worker stacks', () => {
    assert.strictEqual(errorMessage({ message: 'Command failed: tool ' + 'private input '.repeat(1000),
      stderr: Buffer.from('annomod: Missing archive\r\n') }), 'annomod: Missing archive');
    assert.strictEqual(errorMessage(new Error('Error: Error: Source unavailable\n    at worker (worker.js:1)')), 'Source unavailable');
    assert.ok(errorMessage(new Error('x'.repeat(1000))).length <= 500);
    assert.strictEqual(errorMessage('simple error'), 'simple error');
  });

  test('identical skipped checks are grouped without hiding warnings or errors', () => {
    const report: CheckReport = { formatVersion: 1,
      summary: { errors: 1, warnings: 1, complete: false, operationalError: false }, diagnostics: [
        { file: 'a.xml', line: 1, severity: 'info', code: 'patch-skipped', message: 'Missing prerequisite context.' },
        { file: 'b.xml', line: 2, severity: 'info', code: 'patch-skipped', message: 'Missing prerequisite context.' },
        { file: 'a.xml', line: 3, severity: 'warning', code: 'xml-comment', message: 'Invalid comment.' },
        { file: 'b.xml', line: 4, severity: 'error', code: 'guid-ownership', message: 'Wrong owner.' },
        { file: 'modinfo.json', line: 0, severity: 'info', code: 'guid-skipped', message: 'Offline registry.' }
      ] };
    const lines = checkReportLines(report);
    assert.strictEqual(lines.length, 4);
    assert.ok(lines.includes('a.xml:3: [warning] xml-comment: Invalid comment.'));
    assert.ok(lines.includes('b.xml:4: [error] guid-ownership: Wrong owner.'));
    assert.ok(lines.some(line => line.includes('patch-skipped') && line.includes('2 files') && line.includes('a.xml:1')));
    assert.ok(lines.includes('modinfo.json:0: [info] guid-skipped: Offline registry.'));
    assert.strictEqual(checkReportSummary(report), 'Mod check incomplete: 1 error(s), 1 warning(s).');
    report.summary.operationalError = true;
    assert.strictEqual(checkReportSummary(report), 'Mod check failed: 1 error(s), 1 warning(s).');
    report.summary = { errors: 0, warnings: 0, complete: true, operationalError: false };
    assert.strictEqual(checkReportSummary(report), 'Mod check: 0 error(s), 0 warning(s).');
  });
});
