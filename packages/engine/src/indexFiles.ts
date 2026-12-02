import { indexFile } from "./indexFile.js";
import { PoolError, type ParsePool } from "./parsePool.js";
import type { Lang, Unit } from "./types.js";

export interface IndexFilesInput {
  path: string;
  lang: Lang;
  /** Changes whenever the file's content may have (e.g. mtime + size). */
  stamp: string;
  read(): string;
}

/** Parsed units per file path, reused while the file's stamp is unchanged. */
export type UnitCache = Map<string, { stamp: string; units: Unit[] }>;

export interface IndexFilesOptions {
  onProgress?: (done: number, total: number) => void;
  /** Worker threads to parse on. Used only when enough files changed to repay the hand-off. */
  pool?: ParsePool;
}

const YIELD_EVERY = 16;
const POOL_MIN_FILES = Number(process.env.TRACEDECK_POOL_MIN_FILES) || 150; // env: lets a smoke test exercise the pool on a small repo

/** Re-parses only files whose stamp changed; drops cache entries for files no longer listed. */
export async function indexFiles(
  files: readonly IndexFilesInput[],
  cache: UnitCache,
  opts: IndexFilesOptions | ((done: number, total: number) => void) = {},
): Promise<{ units: Unit[]; failed: { path: string; error: string }[] }> {
  const { onProgress, pool } = typeof opts === "function" ? { onProgress: opts, pool: undefined } : opts;
  const present = new Set(files.map((f) => f.path));
  for (const p of cache.keys()) if (!present.has(p)) cache.delete(p);

  const perFile: (Unit[] | undefined)[] = new Array(files.length);
  const misses: number[] = [];
  files.forEach((f, i) => {
    const hit = cache.get(f.path);
    if (hit?.stamp === f.stamp) perFile[i] = hit.units;
    else misses.push(i);
  });

  const failures = new Map<number, string>();
  let done = 0;
  const parseOne = async (i: number, viaPool: boolean) => {
    const f = files[i];
    try {
      const job = { path: f.path, source: f.read(), lang: f.lang };
      let parsed: Unit[];
      try {
        parsed = viaPool ? await pool!.parse(job) : await indexFile(job);
      } catch (err) {
        if (!(err instanceof PoolError)) throw err;
        parsed = await indexFile(job); // the worker broke, not the file
      }
      cache.set(f.path, { stamp: f.stamp, units: parsed });
      perFile[i] = parsed;
    } catch (err) {
      cache.delete(f.path);
      failures.set(i, err instanceof Error ? err.message : String(err));
    }
  };

  if (pool && misses.length >= POOL_MIN_FILES) {
    let next = 0;
    const lane = async () => {
      while (next < misses.length) {
        await parseOne(misses[next++], true);
        if (++done % YIELD_EVERY === 0) onProgress?.(done, misses.length);
      }
    };
    await Promise.all(Array.from({ length: pool.size * 2 }, lane));
  } else {
    // Parsing is awaited-microtask work, which never lets the host's event loop (UI, other extensions) run.
    for (const i of misses) {
      if (++done % YIELD_EVERY === 0) {
        onProgress?.(done, misses.length);
        await new Promise((r) => setImmediate(r));
      }
      await parseOne(i, false);
    }
  }

  const units = perFile.flatMap((u) => u ?? []);
  const failed = [...failures].sort((a, b) => a[0] - b[0]).map(([i, error]) => ({ path: files[i].path, error }));
  return { units, failed };
}
