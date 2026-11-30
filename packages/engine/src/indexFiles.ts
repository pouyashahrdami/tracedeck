import { indexFile } from "./indexFile.js";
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

/** Re-parses only files whose stamp changed; drops cache entries for files no longer listed. */
export async function indexFiles(files: readonly IndexFilesInput[], cache: UnitCache): Promise<{ units: Unit[]; failed: { path: string; error: string }[] }> {
  const present = new Set(files.map((f) => f.path));
  for (const p of cache.keys()) if (!present.has(p)) cache.delete(p);
  const units: Unit[] = [];
  const failed: { path: string; error: string }[] = [];
  for (const f of files) {
    const hit = cache.get(f.path);
    if (hit?.stamp === f.stamp) {
      units.push(...hit.units);
      continue;
    }
    try {
      const parsed = await indexFile({ path: f.path, source: f.read(), lang: f.lang });
      cache.set(f.path, { stamp: f.stamp, units: parsed });
      units.push(...parsed);
    } catch (err) {
      cache.delete(f.path);
      failed.push({ path: f.path, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { units, failed };
}
