import { Worker } from "node:worker_threads";
import type { IndexInput } from "./indexFile.js";
import type { Unit } from "./types.js";

/** A parse that failed because the worker itself broke (not because the file is bad): the caller may parse in-process instead. */
export class PoolError extends Error {}

export interface ParsePool {
  size: number;
  parse(job: IndexInput): Promise<Unit[]>;
  close(): Promise<void>;
}

interface Pending {
  resolve(units: Unit[]): void;
  reject(err: Error): void;
}

/** Parses files on `size` worker threads. Tree-sitter's wasm parser is single-threaded, so this is the way to use more than one core. */
const JOB_TIMEOUT_MS = 60_000;

/** Parses files on `size` worker threads, started on first use. Tree-sitter's wasm parser is single-threaded, so this is the way to use more than one core. */
export function createParsePool(workerFile: string, size: number): ParsePool {
  let nextId = 0;
  interface Slot {
    w: Worker;
    pending: Map<number, Pending>;
    dead: boolean;
  }
  let slots: Slot[] | undefined;
  const start = (): Slot[] =>
    Array.from({ length: size }, () => {
      const slot: Slot = { w: new Worker(workerFile), pending: new Map(), dead: false };
      const failAll = (err: Error) => {
        slot.dead = true; // never route another job to a worker that crashed or failed to load: it would never answer
        for (const p of slot.pending.values()) p.reject(err);
        slot.pending.clear();
      };
      slot.w.on("message", (m: { id: number; units?: Unit[]; error?: string }) => {
        const p = slot.pending.get(m.id);
        slot.pending.delete(m.id);
        if (!p) return;
        if (m.units) p.resolve(m.units);
        else p.reject(new Error(m.error ?? "parse failed"));
      });
      slot.w.on("error", (e: Error) => failAll(new PoolError(`parse worker crashed: ${e.message}`)));
      slot.w.on("exit", () => failAll(new PoolError("parse worker exited")));
      return slot;
    });
  return {
    size,
    parse(job) {
      slots ??= start();
      const live = slots.filter((s) => !s.dead);
      if (live.length === 0) return Promise.reject(new PoolError("no live parse workers"));
      const slot = live.reduce((a, b) => (b.pending.size < a.pending.size ? b : a));
      const id = nextId++;
      return new Promise<Unit[]>((resolve, reject) => {
        // A worker stuck in a parse would hold its lane forever; give up on it and let the caller parse in-process.
        const timer = setTimeout(() => {
          slot.dead = true;
          void slot.w.terminate();
          for (const p of slot.pending.values()) p.reject(new PoolError("parse worker timed out"));
          slot.pending.clear();
        }, JOB_TIMEOUT_MS);
        slot.pending.set(id, { resolve: (u) => (clearTimeout(timer), resolve(u)), reject: (e) => (clearTimeout(timer), reject(e)) });
        slot.w.postMessage({ ...job, id });
      });
    },
    async close() {
      await Promise.all((slots ?? []).map(({ w }) => w.terminate()));
    },
  };
}
