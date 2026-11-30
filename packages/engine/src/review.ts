import { blastRadius } from "./blast.js";
import { scoreCriticality } from "./criticality.js";
import type { Graph } from "./graph.js";
import { computeSignals } from "./signals.js";
import type { FileHistory } from "./fileHistory.js";
import { TEST_PATH } from "./sourceFiles.js";
import type { Unit } from "./types.js";

/** File path -> changed line ranges (0-based, inclusive) */
export type LineRanges = Map<string, [number, number][]>;

const MAX_BLAST = 40; // blast radius is O(units) per changed unit; rank the rest by score alone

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

/** Changed functions, highest criticality first. */
export function rankChangedUnits(units: Unit[], graph: Graph, changes: LineRanges) {
  return units
    .filter((u) => u.kind !== "class" && changes.get(u.path)?.some(([a, b]) => a <= u.endLine && b >= u.startLine))
    .map((u) => ({ u, c: scoreCriticality(computeSignals(u, graph)), sens: computeSignals(u, graph).sensitive }))
    .sort((a, b) => b.c.score - a.c.score || a.u.path.localeCompare(b.u.path));
}

export interface TestImpact {
  /** Sorted test file paths that reach at least one changed function (or were changed directly). */
  testFiles: string[];
  /** Changed unit id -> sorted test file paths reaching it. */
  byUnit: Map<string, string[]>;
}

/** Test Impact Analysis: find every test file whose call chain reaches a changed unit. */
export function impactedTests(units: Unit[], graph: Graph, changes: LineRanges): TestImpact {
  const ranked = rankChangedUnits(units, graph, changes);
  const allTestFiles = new Set<string>();
  const byUnit = new Map<string, string[]>();

  for (const p of changes.keys()) {
    if (TEST_PATH.test(p)) allTestFiles.add(p);
  }

  for (const { u } of ranked) {
    const unitTests = new Set<string>();
    if (TEST_PATH.test(u.path)) unitTests.add(u.path);
    const blast = blastRadius(u.id, graph);
    for (const node of blast?.affected ?? []) {
      if (TEST_PATH.test(node.unit.path)) unitTests.add(node.unit.path);
    }
    if (unitTests.size > 0) {
      const sorted = [...unitTests].sort();
      byUnit.set(u.id, sorted);
      for (const f of sorted) allTestFiles.add(f);
    }
  }

  return { testFiles: [...allTestFiles].sort(), byUnit };
}

export interface ReviewExtras {
  /** Marks a function a human already reviewed at its current body. */
  isReviewed?(unit: Unit): boolean;
  /** Folder the task was meant to touch (posix, relative to the repo); changes elsewhere are flagged. */
  scope?: string;
  /** Per-file git history; shown as the reason next to each function's score. */
  history?: Map<string, FileHistory>;
  /** How many days of history `history` covers, for the wording. */
  historyDays?: number;
  /** Recent commit subjects that touched each function (unit id), newest first. */
  why?: Map<string, string[]>;
}

/** "Review this first": changed functions ranked by criticality, with how far each change reaches. */
export function buildReviewMarkdown(units: Unit[], graph: Graph, changes: LineRanges, extras: ReviewExtras = {}): string {
  const ranked = rankChangedUnits(units, graph, changes);
  const indexedPaths = new Set(units.map((u) => u.path));
  const unindexed = [...changes.keys()].filter((p) => !indexedPaths.has(p));

  const tested = reachedByTests(graph);
  const scope = extras.scope?.replace(/^\.?\/+|\/+$/g, "");
  const outside = (u: Unit) => !!scope && u.path !== scope && !u.path.startsWith(scope + "/");
  const out = ["# Review these first", ""];
  if (ranked.length === 0) {
    out.push("No changed code maps to an indexed function.");
  } else {
    const done = extras.isReviewed ? ranked.filter((r) => extras.isReviewed!(r.u)).length : 0;
    out.push(
      `${ranked.length} changed functions across ${new Set(ranked.map((r) => r.u.path)).size} files, highest risk first.` +
        (extras.isReviewed ? ` ${done} of ${ranked.length} reviewed.` : "") +
        (scope ? ` ${ranked.filter((r) => outside(r.u)).length} of ${ranked.length} changed functions are outside \`${scope}/\`.` : ""),
      "",
    );
    ranked.forEach((r, i) => {
      const blast = i < MAX_BLAST ? blastRadius(r.u.id, graph) : undefined;
      const reach = blast
        ? ` · reaches ${blast.affected.length} units${blast.entryPoints.length ? `, ${blast.entryPoints.length} entry points` : ""}` +
          (blast.sure < blast.affected.length ? ` (${blast.sure} certain)` : "")
        : "";
      const untested = !TEST_PATH.test(r.u.path) && !tested.has(r.u.id) ? " · untested" : "";
      const reviewed = extras.isReviewed?.(r.u) ? " · ✓ reviewed" : "";
      const h = extras.history?.get(r.u.path);
      const hist = h ? ` · ${h.commits} ${h.commits === 1 ? "commit" : "commits"} in ${extras.historyDays ?? "?"}d by ${h.authors} ${h.authors === 1 ? "author" : "authors"}` : "";
      const tags = hist + (r.sens.length ? ` · ${r.sens.join(", ")}` : "") + untested + reviewed + (outside(r.u) ? " · outside scope" : "");
      out.push(`${i + 1}. \`${r.u.qualifiedName}\` (${r.u.path}:${r.u.startLine + 1}): ${r.c.level} ${r.c.score}${reach}${tags}`);
      const why = extras.why?.get(r.u.id);
      if (why?.length) out.push(`   why: ${why.join("; ")}`);
    });
  }
  const testImpact = impactedTests(units, graph, changes);
  if (testImpact.testFiles.length) out.push("", "## Impacted tests", ...testImpact.testFiles.slice(0, 30).map((p) => `- ${p}`));
  if (unindexed.length) out.push("", "## Changed files with no indexed functions", ...unindexed.slice(0, 30).map((p) => `- ${p}`));
  return out.join("\n") + "\n";
}
