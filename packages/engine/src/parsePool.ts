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
export function createParsePool(workerFile: string, size: number): ParsePool {
  let nextId = 0;
  const workers = Array.from({ length: size }, () => {
    const w = new Worker(workerFile);
    const pending = new Map<number, Pending>();
    const failAll = (err: Error) => {
      for (const p of pending.values()) p.reject(err);
      pending.clear();
    };
    w.on("message", (m: { id: number; units?: Unit[]; error?: string }) => {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (!p) return;
      if (m.units) p.resolve(m.units);
      else p.reject(new Error(m.error ?? "parse failed"));
    });
    w.on("error", (e: Error) => failAll(new PoolError(`parse worker crashed: ${e.message}`)));
    w.on("exit", () => failAll(new PoolError("parse worker exited")));
    return { w, pending };
  });
  return {
    size,
    parse(job) {
      const slot = workers.reduce((a, b) => (b.pending.size < a.pending.size ? b : a));
      const id = nextId++;
      return new Promise<Unit[]>((resolve, reject) => {
        slot.pending.set(id, { resolve, reject });
        slot.w.postMessage({ ...job, id });
      });
    },
    async close() {
      await Promise.all(workers.map(({ w }) => w.terminate()));
    },
  };
}
