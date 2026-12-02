import type { Graph } from "./graph.js";
import type { Unit } from "./types.js";

export interface Ranked {
  unit: Unit;
  score: number;
}

/**
 * PageRank over the call graph (a call is a vote for the callee), the way repo maps for coding agents rank symbols.
 * Raw caller counts reward utilities everything touches; this rewards functions that important functions lean on.
 * With `focus`, the random jump lands only on those units, so the ranking answers "what matters around this code".
 */
export function rankImportance(graph: Graph, opts: { focus?: (u: Unit) => boolean; limit?: number; damping?: number; iterations?: number } = {}): Ranked[] {
  const damping = opts.damping ?? 0.85;
  const nodes = graph.units.filter((u) => u.kind !== "class");
  const n = nodes.length;
  if (n === 0) return [];
  const index = new Map(nodes.map((u, i) => [u.id, i]));
  const out: Int32Array[] = nodes.map((u) => Int32Array.from(new Set(graph.calleesOf(u.id).map((c) => index.get(c.id)).filter((i): i is number => i !== undefined))));

  const jump = new Float64Array(n);
  const focused = opts.focus ? nodes.flatMap((u, i) => (opts.focus!(u) ? [i] : [])) : [];
  if (focused.length) for (const i of focused) jump[i] = 1 / focused.length;
  else jump.fill(1 / n);

  let rank = Float64Array.from(jump);
  for (let it = 0; it < (opts.iterations ?? 30); it++) {
    const next = new Float64Array(n);
    let dangling = 0;
    for (let i = 0; i < n; i++) {
      const targets = out[i];
      if (targets.length === 0) dangling += rank[i];
      else {
        const share = rank[i] / targets.length;
        for (const t of targets) next[t] += share;
      }
    }
    for (let i = 0; i < n; i++) next[i] = damping * (next[i] + dangling * jump[i]) + (1 - damping) * jump[i];
    rank = next;
  }
  return nodes
    .map((unit, i) => ({ unit, score: rank[i] }))
    .sort((a, b) => b.score - a.score || a.unit.id.localeCompare(b.unit.id))
    .slice(0, opts.limit ?? 20);
}
