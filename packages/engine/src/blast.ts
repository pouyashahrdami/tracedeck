import { detectEntryPoints } from "./flow.js";
import { getGraphUnit, type Graph } from "./graph.js";
import { computeSignals, type SensitiveTag } from "./signals.js";
import type { Unit } from "./types.js";

export interface BlastNode {
  unit: Unit;
  /** Call hops from the changed unit (1 = direct caller) */
  depth: number;
  /** True when some hop on the way here goes through a function name that several functions share, so the link is a guess. */
  fuzzy: boolean;
}

export interface BlastRadius {
  center: Unit;
  /** Transitive callers, nearest first */
  affected: BlastNode[];
  /** Callers reached only through unique names (the call graph links by name, so shared names inflate `affected`). */
  sure: number;
  /** Affected units that look like entry points (routes, mains, roots) */
  entryPoints: BlastNode[];
  files: string[];
  /** Sensitive tags on the unit itself or anything that calls it */
  sensitive: Partial<Record<SensitiveTag, Unit[]>>;
}

/** Everything that can reach `unitId` through callers: "what breaks if I change this". */
export function blastRadius(unitId: string, graph: Graph): BlastRadius | undefined {
  const center = getGraphUnit(graph, unitId);
  if (!center) return undefined;

  const nameCount = new Map<string, number>();
  for (const u of graph.units) if (u.kind !== "class") nameCount.set(u.name, (nameCount.get(u.name) ?? 0) + 1);
  const shared = (u: Unit) => (nameCount.get(u.name) ?? 0) > 1;

  const seen = new Set([center.id]); // also stops cycles
  const affected: BlastNode[] = [];
  const fuzzyOf = new Map<string, boolean>([[center.id, false]]);
  let frontier = [center];
  for (let depth = 1; frontier.length > 0; depth++) {
    const next: Unit[] = [];
    for (const u of frontier) {
      for (const caller of graph.callersOf(u.id)) {
        if (seen.has(caller.id)) continue;
        seen.add(caller.id);
        const fuzzy = (fuzzyOf.get(u.id) ?? false) || shared(u);
        fuzzyOf.set(caller.id, fuzzy);
        affected.push({ unit: caller, depth, fuzzy });
        next.push(caller);
      }
    }
    frontier = next;
  }

  const entryIds = new Set(detectEntryPoints(graph, graph.units, Infinity).map((e) => e.unit.id));
  const sensitive: BlastRadius["sensitive"] = {};
  for (const u of [center, ...affected.map((n) => n.unit)]) {
    for (const tag of computeSignals(u, graph).sensitive) (sensitive[tag] ??= []).push(u);
  }
  return {
    center,
    affected,
    sure: affected.filter((n) => !n.fuzzy).length,
    entryPoints: affected.filter((n) => entryIds.has(n.unit.id)),
    files: [...new Set([center, ...affected.map((n) => n.unit)].map((u) => u.path))].sort(),
    sensitive,
  };
}

const LIST_CAP = 60;
const loc = (u: Unit) => `\`${u.qualifiedName}\` (${u.path}:${u.startLine + 1})`;

/** Markdown report, readable by a person and pasteable into an AI prompt. */
export function formatBlastMarkdown(r: BlastRadius): string {
  const maxDepth = r.affected.at(-1)?.depth ?? 0;
  const out = [
    `# Blast radius: ${loc(r.center)}`,
    "",
    r.affected.length === 0
      ? "Nothing in the indexed code calls this, so changing it affects no other indexed unit."
      : `Changing this can affect **${r.affected.length}** units across **${r.files.length}** files, up to ${maxDepth} call hops away.`,
  ];
  if (r.entryPoints.length > 0) {
    out.push("", "## Entry points reached", ...r.entryPoints.map((n) => `- ${loc(n.unit)}, ${n.depth} hops`));
  }
  const tags = Object.entries(r.sensitive) as [SensitiveTag, Unit[]][];
  if (tags.length > 0) {
    out.push("", "## Sensitive surfaces on this path");
    for (const [tag, units] of tags) out.push(`- **${tag}**: ${units.slice(0, 8).map((u) => `\`${u.qualifiedName}\``).join(", ")}${units.length > 8 ? `, +${units.length - 8} more` : ""}`);
  }
  if (r.affected.length > 0) {
    out.push("", "## Callers by distance");
    for (const n of r.affected.slice(0, LIST_CAP)) out.push(`- ${n.depth}: ${loc(n.unit)}`);
    if (r.affected.length > LIST_CAP) out.push(`- …and ${r.affected.length - LIST_CAP} more`);
  }
  return out.join("\n") + "\n";
}
