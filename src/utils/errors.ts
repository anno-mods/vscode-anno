/** Keep user-facing background failures readable; full stacks remain on Error.stack. */
export function errorMessage(error: unknown): string {
  const failure = error as { message?: unknown; stderr?: unknown } | undefined;
  const stderr = typeof failure?.stderr === 'string' || Buffer.isBuffer(failure?.stderr) ? String(failure.stderr).trim() : '';
  const message = stderr || (typeof failure?.message === 'string' ? failure.message : String(error));
  const concise = message.split(/\r?\n\s+at\s/)[0].replace(/^(?:Error:\s*)+/, '').replace(/\s+/g, ' ').trim();
  return concise.length > 500 ? concise.slice(0, 499) + '…' : concise;
}
