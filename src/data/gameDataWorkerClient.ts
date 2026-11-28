import { Worker } from 'worker_threads';
import * as path from 'path';
import type { GameDataJob } from './gameDataWorker';
interface Work { job: GameDataJob; resolve(value: any): void; reject(error: Error): void; }
interface Slot { worker: Worker; active?: Work; timer?: NodeJS.Timeout; }
const slots = new Set<Slot>();
const queue: Work[] = [];
const shared = new Map<string, Promise<any>>();
function dispatch() {
  while (queue.length) {
    let slot = [...slots].find(candidate => !candidate.active);
    if (!slot && slots.size < 2) {
      let worker: Worker;
      try { worker = new Worker(path.join(__dirname, 'gameDataWorker.js')); }
      catch (error: any) { queue.shift()!.reject(error); continue; }
      slot = { worker }; slots.add(slot);
      const current = slot;
      worker.on('message', message => {
        const work = current.active; current.active = undefined;
        if (message.error) { work?.reject(new Error(message.error)); } else { work?.resolve(message.result); }
        worker.unref();
        current.timer = setTimeout(() => { if (!current.active) { slots.delete(current); void worker.terminate(); } }, 30000);
        current.timer.unref(); dispatch();
      });
      worker.on('error', error => { current.active?.reject(error); current.active = undefined; slots.delete(current); dispatch(); });
      worker.on('exit', code => { if (current.active) { current.active.reject(new Error(`Game data worker exited (${code})`)); } slots.delete(current); dispatch(); });
    }
    if (!slot) { return; }
    clearTimeout(slot.timer!); slot.active = queue.shift()!; slot.worker.ref(); slot.worker.postMessage(slot.active.job);
  }
}
/** Two reusable workers; concurrent identical jobs share a single operation. */
export function runGameDataJob<T>(job: GameDataJob): Promise<T> {
  const key = JSON.stringify(job), previous = shared.get(key);
  if (previous) { return previous; }
  const work = new Promise<T>((resolve, reject) => { queue.push({ job, resolve, reject }); dispatch(); });
  shared.set(key, work);
  void work.finally(() => { if (shared.get(key) === work) { shared.delete(key); } }).catch(() => {});
  return work;
}
