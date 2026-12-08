import * as child from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { resolveTool, runTool } from './runtime';

const MAX_HEADER = 64 * 1024, MAX_PAYLOAD = 128 * 1024 * 1024;
export interface ArchiveReadTiming { clientMs: number; server?: { revisionMs: number; openMs: number; readMs: number; indexMs: number; totalMs: number }; }
interface Response { id: number; ok: boolean; byteLength: number; protocolVersion?: number; methods?: string[]; timings?: ArchiveReadTiming['server']; error?: { code: string; message: string }; }
interface Pending { resolve(value: { header: Response; bytes: Buffer }): void; reject(error: Error): void; timer: NodeJS.Timeout; }
export interface ArchiveFileInfo { name: string; type: 'file' | 'directory'; size: number; }
export class ArchiveSessionError extends Error { constructor(public readonly code: string, message: string) { super(message); } }
export interface SessionOptions { timeoutMs?: number; }

/** One serial native archive reader. IDs allow callers to queue concurrent reads. */
export class AnnomodSession {
  private readonly process: child.ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private readonly ready: Promise<void>;
  private readonly buffers: Buffer[] = [];
  private buffered = 0;
  private offset = 0;
  private headerLength?: number;
  private response?: Response;
  private nextId = 0;
  private stopped = false;
  private stderr = '';
  private methods: string[] = [];

  constructor(external: string, source: string, private readonly options: SessionOptions = {}, private readonly onClose?: () => void) {
    const command = resolveTool(external, 'annomod');
    this.process = child.spawn(command.file, [...command.args, 'serve', '--stdio', '--source', path.resolve(source)], { stdio: 'pipe', windowsHide: true });
    this.process.stdout.on('data', (data: Buffer) => {
      this.buffers.push(data); this.buffered += data.length;
      try { this.consume(); } catch (error: any) { this.fail(new Error(`Invalid annomod session response: ${error.message}`)); }
    });
    this.process.stderr.on('data', data => { this.stderr = (this.stderr + data.toString()).slice(-8192); });
    this.process.on('error', error => this.fail(error));
    this.process.stdin.on('error', error => this.fail(error));
    this.process.stdout.on('error', error => this.fail(error));
    this.process.stderr.on('error', error => this.fail(error));
    this.process.on('exit', (code, signal) => this.fail(new Error(`Annomod session exited (${signal ?? code}). ${this.stderr.trim()}`)));
    this.ready = this.exchange({ method: 'hello' }).then(({ header }) => {
      this.methods = header.methods ?? ['read'];
      if (header.protocolVersion !== 1) { this.fail(new Error('Unsupported annomod session protocol')); throw new Error('Unsupported annomod session protocol'); }
    });
    void this.ready.catch(() => {});
  }

  get closed(): boolean { return this.stopped; }

  async supports(...methods: string[]): Promise<boolean> {
    await this.ready;
    return methods.every(method => this.methods.includes(method));
  }

  async read(relative: string, timing?: (value: ArchiveReadTiming) => void): Promise<Buffer | undefined> {
    const started = Date.now();
    await this.ready;
    const result = await this.exchange({ method: 'read', path: relative });
    timing?.({ clientMs: Date.now() - started, server: result.header.timings });
    if (!result.header.ok) {
      if (result.header.error?.code === 'not_found') { return undefined; }
      throw new Error(result.header.error?.message ?? 'Annomod archive read failed');
    }
    return result.bytes;
  }

  async metadata(method: 'stat', relative: string): Promise<ArchiveFileInfo>;
  async metadata(method: 'readDirectory', relative: string): Promise<ArchiveFileInfo[]>;
  async metadata(method: 'stat' | 'readDirectory', relative: string): Promise<ArchiveFileInfo | ArchiveFileInfo[]> {
    await this.ready;
    if (!this.methods.includes(method)) { throw new Error('Update Annomod CLI to browse game files.'); }
    const result = await this.exchange({ method, path: relative });
    if (!result.header.ok) { throw new ArchiveSessionError(result.header.error?.code ?? 'request_failed', result.header.error?.message ?? 'Archive lookup failed'); }
    return JSON.parse(result.bytes.toString('utf8'));
  }

  dispose(): void { this.fail(new Error('Annomod session closed')); }

  private reference(active: boolean): void {
    if (active) { this.process.ref(); } else { this.process.unref(); }
    for (const stream of [this.process.stdin, this.process.stdout, this.process.stderr]) {
      const handle = stream as unknown as { ref?(): void; unref?(): void };
      if (active) { handle.ref?.(); } else { handle.unref?.(); }
    }
  }

  private exchange(request: object): Promise<{ header: Response; bytes: Buffer }> {
    if (this.stopped) { return Promise.reject(new Error('Annomod session is closed')); }
    if (this.pending.size >= 256) { return Promise.reject(new Error('Annomod session request queue is full')); }
    const id = ++this.nextId, text = Buffer.from(JSON.stringify({ ...request, id }));
    if (text.length > MAX_HEADER) { return Promise.reject(new Error('Annomod request header is too large')); }
    this.reference(true);
    const prefix = Buffer.alloc(4); prefix.writeUInt32LE(text.length);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error('Annomod session request timed out')), this.options.timeoutMs ?? 120000);
      this.pending.set(id, { resolve, reject, timer });
      this.process.stdin.write(Buffer.concat([prefix, text]));
    });
  }

  private take(length: number): Buffer {
    const result = Buffer.allocUnsafe(length);
    let written = 0;
    while (written < length) {
      const first = this.buffers[0], count = Math.min(length - written, first.length - this.offset);
      first.copy(result, written, this.offset, this.offset + count);
      written += count; this.offset += count;
      if (this.offset === first.length) { this.buffers.shift(); this.offset = 0; }
    }
    this.buffered -= length;
    return result;
  }

  private consume(): void {
    while (!this.stopped) {
      if (this.headerLength === undefined) {
        if (this.buffered < 4) { return; }
        this.headerLength = this.take(4).readUInt32LE();
        if (!this.headerLength || this.headerLength > MAX_HEADER) { throw new Error('Invalid header length'); }
      }
      if (!this.response) {
        if (this.buffered < this.headerLength) { return; }
        const header = JSON.parse(this.take(this.headerLength).toString('utf8'));
        if (!Number.isSafeInteger(header.id) || !this.pending.has(header.id) || typeof header.ok !== 'boolean'
          || !Number.isSafeInteger(header.byteLength) || header.byteLength < 0 || header.byteLength > MAX_PAYLOAD) {
          throw new Error('Invalid response header');
        }
        this.response = header;
      }
      const header = this.response!;
      if (this.buffered < header.byteLength) { return; }
      const bytes = this.take(header.byteLength), work = this.pending.get(header.id)!;
      this.pending.delete(header.id); clearTimeout(work.timer);
      this.response = undefined; this.headerLength = undefined;
      work.resolve({ header, bytes });
      if (!this.pending.size) {
        this.reference(false);
      }
    }
  }

  private fail(error: Error): void {
    if (this.stopped) { return; }
    this.stopped = true;
    for (const work of this.pending.values()) { clearTimeout(work.timer); work.reject(error); }
    this.pending.clear(); this.buffers.length = 0; this.buffered = 0;
    this.process.stdin.destroy(); this.process.stdout.destroy(); this.process.stderr.destroy(); this.process.kill();
    this.onClose?.();
  }
}

const sessions = new Map<string, { binary: string; client: AnnomodSession }>();
const capabilities = new Map<string, Promise<boolean>>();
function binaryKey(external: string): string {
  const file = resolveTool(external, 'annomod').file, stat = fs.statSync(file);
  return JSON.stringify([file, stat.size, stat.mtimeMs, stat.ctimeMs]);
}

async function supportsSessions(external: string): Promise<boolean> {
  const binary = binaryKey(external);
  let supported = capabilities.get(binary);
  if (!supported) {
    supported = runTool(external, 'annomod', ['--capabilities'], { timeout: 5000 }).then(text => JSON.parse(text).serveVersion === 1);
    capabilities.set(binary, supported);
    void supported.catch(() => { capabilities.delete(binary); });
  }
  return supported;
}

/** Probe the shared process without opening archives or changing the tool pin. */
export async function supportsArchiveBrowsing(external: string, source: string): Promise<boolean> {
  if (!(await supportsSessions(external))) { return false; }
  return archiveSession(external, source).supports('stat', 'readDirectory');
}

/** Old tool bundles retain the one-shot read path until they acquire serve support. */
export async function readSessionFile(external: string, source: string, relative: string, timing?: (value: ArchiveReadTiming) => void): Promise<Buffer | undefined> {
  if (!(await supportsSessions(external))) {
    const command = resolveTool(external, 'annomod');
    return new Promise((resolve, reject) => {
      child.execFile(command.file, [...command.args, 'read', '--source', source, relative],
        { encoding: 'buffer', maxBuffer: MAX_PAYLOAD, timeout: 120000 }, (error, stdout, stderr) => {
          if (!error) { resolve(stdout); }
          else if (stderr.toString().includes('Game data does not contain') || stderr.toString().includes('Game data marks deleted:')) { resolve(undefined); }
          else { reject(new Error(stderr.toString() || error.message)); }
        });
    });
  }
  return archiveSession(external, source).read(relative, timing);
}

/** Share one process between previews and the workspace filesystem. */
export function archiveSession(external: string, source: string): AnnomodSession {
  const binary = binaryKey(external);
  const key = JSON.stringify([resolveTool(external, 'annomod').file, path.resolve(source)]);
  let session = sessions.get(key);
  if (!session || session.binary !== binary || session.client.closed) {
    session?.client.dispose();
    const client = new AnnomodSession(external, source, {}, () => { if (sessions.get(key)?.client === client) { sessions.delete(key); } });
    session = { binary, client };
    sessions.set(key, session);
  }
  return session.client;
}

export function disposeAnnomodSessions(): void {
  for (const session of sessions.values()) { session.client.dispose(); }
  sessions.clear();
}
