import type { Level } from "../../engine/src/index.js";

export interface RiskInput {
  level: Level;
  /** Entry points a change can reach through callers. */
  entryPoints: number;
  /** Transitive callers (blast radius size). */
  callers: number;
  /** Callers reached only through unique names; the rest go through names several functions share. */
  sure?: number;
  /** Sensitive tags the unit itself carries (database, filesystem, ...). */
  tags: readonly string[];
}

const LEAD: Record<Level, string> = { HIGH: "High risk.", MEDIUM: "Medium risk.", LOW: "Low risk." };
const TAG_TEXT: Record<string, string> = {
  database: "the database",
  network: "the network",
  filesystem: "the filesystem",
  payment: "payments",
  auth: "authentication",
  exec: "other processes",
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One sentence a person can act on: how risky, how far a change reaches, what it touches. */
export function riskSentence(r: RiskInput): { lead: string; rest: string } {
  const reach =
    r.callers === 0
      ? "Nothing in the index calls this."
      : `A change reaches ${plural(r.entryPoints, "entry point", "entry points")} through ${plural(r.callers, "caller", "callers")}${
          r.sure !== undefined && r.sure < r.callers ? ` (${r.sure} certain, ${r.callers - r.sure} via names shared with other functions)` : ""
        }.`;
  const touches = r.tags.map((t) => TAG_TEXT[t] ?? t);
  const tail = touches.length ? ` Touches ${touches.join(", ")}.` : "";
  return { lead: LEAD[r.level], rest: `${reach}${tail}` };
}

/** Which primary action fits the unit's state; fresh cards get none (asking follow-ups is always there). */
export function primaryAction(hit: "fresh" | "stale" | undefined): { label: string } | undefined {
  if (!hit) return { label: "Ask AI" };
  if (hit === "stale") return { label: "Re-ask AI" };
  return undefined;
}
