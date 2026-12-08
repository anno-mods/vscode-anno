import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { resolveTool, runTool, ToolCancellation } from './runtime';

/** Decode the top DDS image without changing the source or reducing its size. */
export async function prepareDdsPreview(bytes: Buffer, cache: string, external: string, cancellation?: ToolCancellation): Promise<string> {
  if (bytes.length < 128 || bytes.toString('ascii', 0, 4) !== 'DDS ' || bytes.readUInt32LE(4) !== 124) {
    throw new Error('This file does not contain a valid DDS header.');
  }
  const tool = resolveTool(external, 'texconv'), stat = await fs.promises.stat(tool.file);
  const key = createHash('sha256').update('dds-viewer-v2').update(JSON.stringify([tool.file, stat.size, stat.mtimeMs])).update(bytes).digest('hex');
  await fs.promises.mkdir(cache, { recursive: true });
  const destination = path.join(cache, key + '.png');
  try {
    if ((await fs.promises.stat(destination)).size > 0) {
      const now = new Date(); await fs.promises.utimes(destination, now, now); return destination;
    }
  } catch { /* Decode a new or changed texture. */ }
  const folder = await fs.promises.mkdtemp(path.join(cache, '.stage-'));
  try {
    const input = path.join(folder, 'image.dds');
    await fs.promises.writeFile(input, bytes);
    await runTool(external, 'texconv', ['-y', '--ignore-srgb', '-m', '1', '-ft', 'png', '-f', 'R8G8B8A8_UNORM', '-o', folder,
      ...(process.platform === 'win32' ? [] : ['--']), input], {}, cancellation);
    await fs.promises.rename(path.join(folder, 'image.png'), destination);
    return destination;
  } finally { await fs.promises.rm(folder, { recursive: true, force: true }); }
}
