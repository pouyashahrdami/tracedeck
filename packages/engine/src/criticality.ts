import type { Signals, SensitiveTag } from "./signals.js";

export type Level = "LOW" | "MEDIUM" | "HIGH";

export interface Criticality {
  /** 0-100 */
  score: number;
  level: Level;
  /** Human-readable facts behind the score, in descending weight */
  reasons: string[];
}

const SENSITIVE_WEIGHT: Record<SensitiveTag, number> = {
  payment: 20,
  auth: 20,
  exec: 12,
  database: 10,
  network: 8,
  filesystem: 8,
};

/**
 * Deterministic criticality: the score comes only from static signals so it is
 * stable and explainable. An LLM may later phrase the reasons, never the score.
 */
export function scoreCriticality(s: Signals): Criticality {
  const parts: { points: number; reason: string }[] = [];

  if (s.callerCount > 0) {
    const places = `${s.callerCount} ${s.callerCount === 1 ? "place" : "places"}`;
    const where =
      s.callerFiles > 0
        ? ` across ${s.callerFiles} other ${s.callerFiles === 1 ? "file" : "files"}`
        : " within its own file";
    parts.push({
      points: Math.min(30, s.callerCount * 3) + Math.min(15, s.callerFiles * 3),
      reason: `Called from ${places}${where}`,
    });
  }
  for (const tag of s.sensitive) {
    parts.push({ points: SENSITIVE_WEIGHT[tag], reason: `Touches ${tag}` });
  }
  if (s.exported) {
    parts.push({ points: 10, reason: "Part of the exported public surface" });
  }
  const branchPoints = Math.min(15, Math.round((s.complexity - 1) * 1.5));
  if (branchPoints > 0) {
    parts.push({
      points: branchPoints,
      reason: s.complexity >= 10 ? `High branching complexity (${s.complexity})` : `Branching complexity ${s.complexity}`,
    });
  }

  const score = Math.min(100, parts.reduce((sum, p) => sum + p.points, 0));
  const level: Level = score >= 60 ? "HIGH" : score >= 25 ? "MEDIUM" : "LOW";
  const reasons = parts
    .filter((p) => p.points > 0)
    .sort((a, b) => b.points - a.points)
    .map((p) => p.reason);
  return { score, level, reasons };
}
