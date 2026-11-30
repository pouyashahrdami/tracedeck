import { blastRadius } from "./blast.js";
import { scoreCriticality } from "./criticality.js";
import type { Graph } from "./graph.js";
import { computeSignals } from "./signals.js";
import type { Unit } from "./types.js";

/** File path -> changed line ranges (0-based, inclusive) */
export type LineRanges = Map<string, [number, number][]>;

const MAX_BLAST = 40; // blast radius is O(units) per changed unit; rank the rest by score alone

const TEST_PATH = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[a-z]+$/i;

/**
 * Ids of every function reachable from a test-file function through calls.
 * shortcut: the graph links calls by name only, so a test calling a same-named function elsewhere
 * counts as covering this one (hides some untested code); upgrade when the graph resolves imports.
 */
function reachedByTests(graph: Graph): Set<string> {
  const seen = new Set<string>();
  const queue = graph.units.filter((u) => TEST_PATH.test(u.path));
  while (queue.length) {
    for (const callee of graph.calleesOf(queue.pop()!.id)) {
      if (!seen.has(callee.id)) {
        seen.add(callee.id);
        queue.push(callee);
      }
    }
  }
  return seen;
}

/** Parses `git diff -U0` output into changed ranges on the new side of each file. */
export function parseDiffRanges(diff: string): LineRanges {
  const out: LineRanges = new Map();
  let file: string | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const p = line.slice(4).split("\t")[0]!.replace(/^"|"$/g, "");
      file = p === "/dev/null" ? undefined : p.replace(/^b\//, "");
    } else if (file && line.startsWith("@@")) {
      const m = /\+(\d+)(?:,(\d+))?/.exec(line);
      if (!m) continue;
      const start = Number(m[1]) - 1;
      const count = m[2] === undefined ? 1 : Number(m[2]);
      // A pure deletion (count 0) still touches the function around that point.
      const range: [number, number] = [Math.max(start, 0), Math.max(start + count - 1, start, 0)];
      out.set(file, [...(out.get(file) ?? []), range]);
    }
  }
  return out;
}

/** "Review this first": changed functions ranked by criticality, with how far each change reaches. */
export function buildReviewMarkdown(units: Unit[], graph: Graph, changes: LineRanges): string {
  const changed = units.filter(
    (u) => u.kind !== "class" && changes.get(u.path)?.some(([a, b]) => a <= u.endLine && b >= u.startLine),
  );
  const unindexed = [...changes.keys()].filter((p) => !units.some((u) => u.path === p));
  const ranked = changed
    .map((u) => ({ u, c: scoreCriticality(computeSignals(u, graph)), sens: computeSignals(u, graph).sensitive }))
    .sort((a, b) => b.c.score - a.c.score || a.u.path.localeCompare(b.u.path));

  const tested = reachedByTests(graph);
  const out = ["# Review these first", ""];
  if (ranked.length === 0) {
    out.push("No changed code maps to an indexed function.");
  } else {
    out.push(`${ranked.length} changed functions across ${new Set(ranked.map((r) => r.u.path)).size} files, highest risk first.`, "");
    ranked.forEach((r, i) => {
      const blast = i < MAX_BLAST ? blastRadius(r.u.id, graph) : undefined;
      const reach = blast
        ? ` · reaches ${blast.affected.length} units${blast.entryPoints.length ? `, ${blast.entryPoints.length} entry points` : ""}`
        : "";
      const untested = !TEST_PATH.test(r.u.path) && !tested.has(r.u.id) ? " · untested" : "";
      const tags = (r.sens.length ? ` · ${r.sens.join(", ")}` : "") + untested;
      out.push(`${i + 1}. \`${r.u.qualifiedName}\` (${r.u.path}:${r.u.startLine + 1}): ${r.c.level} ${r.c.score}${reach}${tags}`);
    });
  }
  if (unindexed.length) out.push("", "## Changed files with no indexed functions", ...unindexed.slice(0, 30).map((p) => `- ${p}`));
  return out.join("\n") + "\n";
}
