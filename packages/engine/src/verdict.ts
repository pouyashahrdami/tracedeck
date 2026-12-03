import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Level } from "./criticality.js";
import type { Unit } from "./types.js";

export const VERDICT_FILE = "verdict.json";

/** The AI's judgment of one changed function. `why` is mandatory so a downgrade can never be silent. */
export interface VerdictItem {
  unit: string;
  level: Level;
  why: string;
  check: string;
  confidence?: number;
}

export interface Verdict {
  base?: string;
  items: VerdictItem[];
}

export type ParsedVerdict = { ok: true; verdict: Verdict } | { ok: false; error: string };

const LEVELS: readonly Level[] = ["LOW", "MEDIUM", "HIGH"];

/** Strict on purpose: the file is written by an agent, and a clear error lets it fix and rewrite. */
export function parseVerdict(text: string): ParsedVerdict {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `not valid JSON (${err instanceof Error ? err.message : err})` };
  }
  const o = raw as { base?: unknown; items?: unknown } | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.items)) return { ok: false, error: 'expected {"items": [...]}' };
  if (o.base !== undefined && typeof o.base !== "string") return { ok: false, error: "base must be a string" };
  const items: VerdictItem[] = [];
  for (const [i, it] of (o.items as Record<string, unknown>[]).entries()) {
    const at = `items[${i}]`;
    const level = typeof it?.level === "string" ? (it.level.toUpperCase() as Level) : undefined;
    if (typeof it?.unit !== "string" || !it.unit) return { ok: false, error: `${at}.unit must be a unit id like "src/a.ts#fn"` };
    if (!level || !LEVELS.includes(level)) return { ok: false, error: `${at}.level must be LOW, MEDIUM or HIGH` };
    if (typeof it.why !== "string" || !it.why.trim()) return { ok: false, error: `${at}.why is required (one line: what breaks or who is hurt if this is wrong)` };
    if (it.check !== undefined && typeof it.check !== "string") return { ok: false, error: `${at}.check must be a string` };
    if (it.confidence !== undefined && !(typeof it.confidence === "number" && it.confidence >= 0 && it.confidence <= 1)) return { ok: false, error: `${at}.confidence must be 0 to 1` };
    items.push({ unit: it.unit, level, why: it.why.trim(), check: (it.check ?? "").trim(), ...(it.confidence !== undefined && { confidence: it.confidence }) });
  }
  return { ok: true, verdict: { base: o.base as string | undefined, items } };
}

export interface LoadedVerdict {
  base?: string;
  byUnit: Map<string, VerdictItem>;
  /** Units whose file changed after the verdict was written: the AI never saw this version. */
  stale: Set<string>;
  /** Ids the AI named that are not in the index (typo, renamed, deleted). */
  unknown: string[];
}

/** Reads `<dir>/verdict.json`. `problem` explains a file that exists but cannot be used. */
export function loadVerdict(dir: string, root: string, units: Pick<Unit, "id" | "path">[]): { verdict?: LoadedVerdict; problem?: string } {
  const file = path.join(dir, VERDICT_FILE);
  if (!existsSync(file)) return {};
  const parsed = parseVerdict(readFileSync(file, "utf8"));
  if (!parsed.ok) return { problem: `${VERDICT_FILE}: ${parsed.error}` };
  const written = statSync(file).mtimeMs;
  const byId = new Map(units.map((u) => [u.id, u]));
  const byUnit = new Map<string, VerdictItem>();
  const stale = new Set<string>();
  const unknown: string[] = [];
  for (const item of parsed.verdict.items) {
    const u = byId.get(item.unit);
    if (!u) {
      unknown.push(item.unit);
      continue;
    }
    byUnit.set(item.unit, item);
    try {
      if (statSync(path.join(root, u.path)).mtimeMs > written) stale.add(item.unit);
    } catch {
      stale.add(item.unit); // file gone: nothing the AI said still applies
    }
  }
  return { verdict: { base: parsed.verdict.base, byUnit, stale, unknown } };
}
