import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Unit } from "./types.js";

export interface ReviewStore {
  /** True while the function body is exactly what a human marked reviewed. */
  isReviewed(unit: Pick<Unit, "id" | "bodyHash">): boolean;
  mark(units: Pick<Unit, "id" | "bodyHash">[]): void;
}

/** File-backed marks: `<dir>/reviewed.json`, unit id -> body hash at the time it was reviewed. */
export function createReviewStore(dir: string): ReviewStore {
  const file = path.join(dir, "reviewed.json");
  let cached: { sig: string; data: Record<string, string> } | undefined;
  const read = (): Record<string, string> => {
    if (!existsSync(file)) return {};
    try {
      const st = statSync(file);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (cached?.sig === sig) return cached.data;
      const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
      cached = { sig, data };
      return data;
    } catch {
      return {}; // an unreadable marks file only costs the user re-marking, never a crash
    }
  };
  return {
    isReviewed: (unit) => read()[unit.id] === unit.bodyHash,
    mark(units) {
      const all = read();
      for (const u of units) all[u.id] = u.bodyHash;
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(all, null, 2));
      renameSync(tmp, file);
    },
  };
}
