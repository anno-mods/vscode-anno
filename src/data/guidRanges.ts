import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';

export const GUID_RANGE_GAMES = ['1800', '117'] as const;
export type GuidRangeGame = typeof GUID_RANGE_GAMES[number];
export const GUID_RANGE_REFRESH_INTERVAL = 24 * 60 * 60 * 1000;
const safe = { start: 1337471142, end: 2147483647 };

export interface GuidRanges {
  safe: { start: number, end: number };
  ranges: { name: string, start: number, end: number }[];
}

function validBounds(start: unknown, end: unknown): boolean {
  return Number.isInteger(start) && Number.isInteger(end)
    && (start as number) > 0 && (end as number) <= safe.end && (start as number) <= (end as number);
}

export function validateGuidRanges(value: unknown): GuidRanges {
  const data = value as GuidRanges;
  if (!data || data.safe?.start !== safe.start || data.safe?.end !== safe.end
    || !Array.isArray(data.ranges) || !data.ranges.length
    || data.ranges.some(range => !range || typeof range.name !== 'string' || !range.name.trim()
      || !validBounds(range.start, range.end))) {
    throw new Error('Invalid or empty GUID ranges');
  }
  return data;
}

/** Shared by the bundled snapshot generator and background updates. */
export function parseGuidRanges(markdown: string): GuidRanges {
  const ranges: GuidRanges['ranges'] = [];
  for (const line of markdown.split('\n')) {
    if (!line.trim().startsWith('|')) { continue; }
    const [, name, startText, endText] = line.split('|').map(cell => cell.trim());
    // Headers, separator rows and the upstream range-start/end markers aren't reservations.
    if (/^:?-+:?$/.test(startText) || startText === 'Start ID'
      || /^range (start|end)$/i.test(name.replace(/[*_]/g, ''))) { continue; }
    const number = (text: string) => /^\d+(?:\.\d{3})*$/.test(text) ? Number(text.replace(/\./g, '')) : NaN;
    const start = number(startText), end = number(endText);
    if (!name || !validBounds(start, end)) { throw new Error(`Invalid GUID range row: ${line}`); }
    ranges.push({ name, start, end });
  }
  return validateGuidRanges({ safe: { ...safe }, ranges });
}

interface DownloadResult { status: number; body: string; etag?: string }
type Downloader = (game: GuidRangeGame, etag?: string) => Promise<DownloadResult>;

function download(game: GuidRangeGame, etag?: string): Promise<DownloadResult> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    headers['User-Agent'] = 'anno-modding-tools';
    if (etag) { headers['If-None-Match'] = etag; }
    const request = https.get(`https://raw.githubusercontent.com/anno-mods/GuidRanges/main/${game}/guids.md`, { headers }, response => {
      if (response.statusCode !== 200 && response.statusCode !== 304) {
        response.resume();
        reject(new Error(`GUID ranges: HTTP ${response.statusCode}`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1024 * 1024) { request.destroy(new Error('GUID ranges response too large')); }
        else { chunks.push(chunk); }
      });
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode!, body: Buffer.concat(chunks).toString('utf8'), etag: response.headers.etag }));
    });
    // Bound the entire request, including slow responses, rather than only idle socket time.
    const timer = setTimeout(() => request.destroy(new Error('GUID ranges download timed out')), 10000);
    request.on('close', () => clearTimeout(timer));
    request.on('error', reject);
  });
}

interface CachedRanges { data: GuidRanges; checkedAt: number; etag?: string }

/** Always serves local data; downloading never blocks hover requests. */
export class GuidRangeStore {
  private cache = new Map<GuidRangeGame, CachedRanges>();
  private attempts = new Map<GuidRangeGame, number>();
  private pending?: Promise<void>;

  constructor(private storage: string, bundled: Record<GuidRangeGame, GuidRanges>,
    private fetchRanges: Downloader = download, private warn: (message: string) => void = console.warn) {
    for (const game of GUID_RANGE_GAMES) {
      let entry: CachedRanges = { data: validateGuidRanges(bundled[game]), checkedAt: 0 };
      try {
        const cached = JSON.parse(fs.readFileSync(this.filename(game), 'utf8')) as CachedRanges;
        validateGuidRanges(cached.data);
        if (!Number.isFinite(cached.checkedAt) || cached.checkedAt < 0 || cached.checkedAt > Date.now()
          || (cached.etag !== undefined && (typeof cached.etag !== 'string' || /[\r\n]/.test(cached.etag)))) {
          throw new Error('Invalid GUID range cache metadata');
        }
        entry = cached;
      } catch { /* Missing or corrupt cache: retain the bundled snapshot. */ }
      this.cache.set(game, entry);
    }
  }

  get(game: GuidRangeGame): GuidRanges { return this.cache.get(game)!.data; }

  refresh(enabled: () => boolean): Promise<void> {
    if (this.pending) { return this.pending; }
    this.pending = this.refreshGames(enabled).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private filename(game: GuidRangeGame): string { return path.join(this.storage, `guidranges-${game}.json`); }

  private async refreshGames(enabled: () => boolean): Promise<void> {
    for (const game of GUID_RANGE_GAMES) {
      if (!enabled()) { return; }
      const cached = this.cache.get(game)!;
      const now = Date.now();
      if (now - Math.max(cached.checkedAt, this.attempts.get(game) ?? 0) < GUID_RANGE_REFRESH_INTERVAL) { continue; }
      this.attempts.set(game, now);
      try {
        const response = await this.fetchRanges(game, cached.etag);
        if (!enabled()) { return; }
        if (response.status !== 200 && response.status !== 304) { throw new Error(`HTTP ${response.status}`); }
        // A bundled snapshot has no server validator, so an unsolicited 304 cannot validate it.
        if (response.status === 304 && !cached.etag) { throw new Error('Unexpected HTTP 304'); }
        const data = response.status === 304 ? cached.data : parseGuidRanges(response.body);
        const updated = { data, checkedAt: Date.now(), etag: response.etag ?? (response.status === 304 ? cached.etag : undefined) };
        await fs.promises.mkdir(this.storage, { recursive: true });
        const filename = this.filename(game);
        // A unique temporary file also keeps simultaneous VS Code windows from sharing a partial write.
        const temporary = `${filename}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        try {
          await fs.promises.writeFile(temporary, JSON.stringify(updated), 'utf8');
          await fs.promises.rename(temporary, filename);
        } finally {
          await fs.promises.unlink(temporary).catch(() => {});
        }
        this.cache.set(game, updated);
      } catch (error) {
        this.warn(`Cannot update Anno ${game} GUID ranges; keeping local data: ${error}`);
      }
    }
  }
}
