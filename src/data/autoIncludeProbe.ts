import * as fs from 'fs';

/** A cheap streaming prefilter. The full XML-aware check still rejects examples
 * inside CDATA/comments; files without this literal never need a full read.
 */
export async function mayHaveAutoInclude(filename: string): Promise<boolean> {
  let tail = '';
  const stream = fs.createReadStream(filename, { encoding: 'utf8', highWaterMark: 64 * 1024 });
  const closed = new Promise<void>(resolve => stream.once('close', resolve));
  try {
    for await (const chunk of stream) {
      const text = tail + chunk;
      if (/auto include/i.test(text)) { return true; }
      tail = text.slice(-11);
    }
    return false;
  }
  finally {
    // Iterator cancellation destroys the stream before its Windows file handle closes.
    stream.destroy();
    await closed;
  }
}
