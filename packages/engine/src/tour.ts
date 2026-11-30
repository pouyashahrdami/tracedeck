import path from "node:path";
import { detectEntryPoints } from "./flow.js";
import { rankHubs, type Graph } from "./graph.js";
import { scoreCriticality } from "./criticality.js";
import { computeSignals } from "./signals.js";
import type { Unit } from "./types.js";

const PER_STEP = 5;

/** A "Day 1" reading path: where execution starts, what everything leans on, what is risky, where the code lives. */
export function buildTourMarkdown(graph: Graph, units: Unit[], summaryOf: (u: Unit) => string | undefined = () => undefined): string {
  const line = (u: Unit, extra?: string) => {
    const note = summaryOf(u) ?? extra;
    return `- [ ] \`${u.qualifiedName}\` (${u.path}:${u.startLine + 1})${note ? `: ${note}` : ""}`;
  };
  const real = units.filter((u) => u.kind !== "class");
  const critical = real
    .map((u) => ({ u, c: scoreCriticality(computeSignals(u, graph)) }))
    .filter((x) => x.c.level !== "LOW")
    .sort((a, b) => b.c.score - a.c.score)
    .slice(0, PER_STEP);
  const folders = new Map<string, number>();
  for (const u of real) {
    const dir = path.posix.dirname(u.path.replace(/\\/g, "/"));
    folders.set(dir, (folders.get(dir) ?? 0) + 1);
  }

  const out = ["# Day 1 tour", "", `${real.length} functions indexed. Read these in order; tick them off as you go.`];
  const entries = detectEntryPoints(graph, units, PER_STEP);
  if (entries.length) out.push("", "## 1. Where execution starts", ...entries.map((e) => line(e.unit, e.reason)));
  const hubs = rankHubs(graph, PER_STEP);
  if (hubs.length) out.push("", "## 2. What everything leans on", ...hubs.map((h) => line(h.unit, `${h.callers} callers, ${h.callees} callees`)));
  if (critical.length) out.push("", "## 3. Handle with care", ...critical.map((x) => line(x.u, `${x.c.level}: ${x.c.reasons[0] ?? ""}`)));
  const top = [...folders].sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (top.length) out.push("", "## 4. Where the code lives", ...top.map(([dir, n]) => `- \`${dir}/\`: ${n} functions`));
  return out.join("\n") + "\n";
}
