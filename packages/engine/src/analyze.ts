import { stripCommentsAndStrings } from "./complexity.js";
import { detectEntryPoints, type EntryPoint } from "./flow.js";
import type { Graph } from "./graph.js";
import { computeSignals, type SensitiveTag } from "./signals.js";
import { TEST_PATH } from "./sourceFiles.js";
import type { Unit } from "./types.js";

const ENTRY_NAMES = new Set(["main", "__main__", "activate", "deactivate", "handler", "default"]);

export interface DeadCodeReport {
  unreferencedInternal: Unit[];
  unusedExports: Unit[];
}

/**
 * Find non-class units with zero callers in the graph, split into internal helpers
 * and exported symbols (excluding test files and conventional entry points).
 */
export function findDeadCode(graph: Graph): DeadCodeReport {
  const unreferencedInternal: Unit[] = [];
  const unusedExports: Unit[] = [];

  for (const u of graph.units) {
    if (u.kind === "class") continue;
    if (TEST_PATH.test(u.path) || ENTRY_NAMES.has(u.name)) continue;
    if (graph.callersOf(u.id).length > 0) continue;

    if (u.exported) unusedExports.push(u);
    else unreferencedInternal.push(u);
  }

  return { unreferencedInternal, unusedExports };
}

export interface CycleReport {
  /** Strongly connected components of >= 2 units in the call graph. */
  unitCycles: string[][];
  /** Strongly connected components of >= 2 files in the file dependency graph. */
  fileCycles: string[][];
}

/** Iterative Tarjan: a call chain in a 20k-function repo is deeper than the JS call stack. */
function tarjanScc(nodes: string[], neighbors: (id: string) => string[]): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  for (const root of nodes) {
    if (indices.has(root)) continue;
    const work: { v: string; next: string[]; i: number }[] = [];
    const enter = (v: string) => {
      indices.set(v, index);
      lowlink.set(v, index);
      index++;
      stack.push(v);
      onStack.add(v);
      work.push({ v, next: neighbors(v), i: 0 });
    };
    enter(root);
    while (work.length) {
      const frame = work[work.length - 1];
      const { v } = frame;
      if (frame.i < frame.next.length) {
        const w = frame.next[frame.i++];
        if (!indices.has(w)) enter(w);
        else if (onStack.has(w)) lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].v;
        lowlink.set(parent, Math.min(lowlink.get(parent)!, lowlink.get(v)!));
      }
      if (lowlink.get(v) === indices.get(v)) {
        const scc: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          scc.push(w);
        } while (w !== v);
        if (scc.length >= 2) sccs.push(scc.sort());
      }
    }
  }
  return sccs;
}

/** Detect circular call dependencies at both the unit and file levels. */
export function findCycles(graph: Graph): CycleReport {
  const unitIds = graph.units.filter((u) => u.kind !== "class").map((u) => u.id);
  const unitCycles = tarjanScc(unitIds, (id) => graph.calleesOf(id).map((c) => c.id));

  const fileDeps = new Map<string, Set<string>>();
  for (const u of graph.units) {
    if (u.kind === "class") continue;
    let deps = fileDeps.get(u.path);
    if (!deps) {
      deps = new Set<string>();
      fileDeps.set(u.path, deps);
    }
    for (const callee of graph.calleesOf(u.id)) {
      if (callee.path !== u.path) deps.add(callee.path);
    }
  }
  const fileCycles = tarjanScc([...fileDeps.keys()], (f) => [...(fileDeps.get(f) ?? [])]);

  return { unitCycles, fileCycles };
}

export interface BoundaryRule {
  from: string;
  forbid: string;
  reason?: string;
}

export interface BoundaryViolation {
  rule: BoundaryRule;
  caller: Unit;
  callee: Unit;
}

function matchesScope(filePath: string, scope: string): boolean {
  const norm = scope.replace(/\\/g, "/").replace(/^\.?\/+|\/+$/g, "");
  if (!norm || norm === ".") return true;
  const fp = filePath.replace(/\\/g, "/");
  return fp === norm || fp.startsWith(`${norm}/`);
}

/** Enforce architectural layer/module boundaries across call-graph edges. */
export function checkBoundaries(graph: Graph, rules: BoundaryRule[]): BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  for (const caller of graph.units) {
    if (caller.kind === "class") continue;
    for (const rule of rules) {
      if (!matchesScope(caller.path, rule.from)) continue;
      for (const callee of graph.calleesOf(caller.id)) {
        if (matchesScope(callee.path, rule.forbid)) {
          violations.push({ rule, caller, callee });
        }
      }
    }
  }
  return violations;
}

export interface SinkPath {
  entryPoint: EntryPoint;
  sink: Unit;
  tags: SensitiveTag[];
  path: Unit[];
}

const DEFAULT_SINK_TAGS: SensitiveTag[] = ["database", "exec", "payment", "auth"];

/** Trace bounded paths from detected entry points to sensitive sinks. */
export function findSinkPaths(
  graph: Graph,
  options?: { tags?: SensitiveTag[]; maxDepth?: number; entryLimit?: number },
): SinkPath[] {
  const targetTags = new Set<SensitiveTag>(options?.tags ?? DEFAULT_SINK_TAGS);
  const maxDepth = options?.maxDepth ?? 8;
  const entries = detectEntryPoints(graph, graph.units, options?.entryLimit ?? 50);
  const results: SinkPath[] = [];

  for (const entryPoint of entries) {
    const queue: Unit[][] = [[entryPoint.unit]];
    const visited = new Set<string>([entryPoint.unit.id]);

    while (queue.length > 0) {
      const chain = queue.shift()!;
      const tip = chain[chain.length - 1]!;
      const matched = computeSignals(tip, graph).sensitive.filter((t) => targetTags.has(t));
      if (matched.length > 0) {
        results.push({ entryPoint, sink: tip, tags: matched, path: chain });
      }
      if (chain.length - 1 >= maxDepth) continue;
      for (const callee of graph.calleesOf(tip.id)) {
        if (visited.has(callee.id)) continue;
        visited.add(callee.id);
        queue.push([...chain, callee]);
      }
    }
  }

  return results;
}

export interface SqlLineageEntry {
  sqlUnit: Unit;
  readers: Unit[];
  writers: Unit[];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Link SQL tables/views/routines to application units that read from or write to them. */
export function sqlLineage(graph: Graph): SqlLineageEntry[] {
  const sqlUnits = graph.units.filter((u) => /\.sql$/i.test(u.path) && u.kind !== "class");
  const appUnits = graph.units.filter((u) => !/\.sql$/i.test(u.path) && u.kind !== "class");
  const out: SqlLineageEntry[] = [];

  for (const sqlUnit of sqlUnits) {
    const escaped = escapeRegExp(sqlUnit.name);
    const readRe = new RegExp(`\\b(?:FROM|JOIN)\\s+(?:[\\w."]+\\.)?["\`\\[]?${escaped}["\`\\]]?\\b`, "i");
    const writeRe = new RegExp(
      `\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM|TRUNCATE(?:\\s+TABLE)?)\\s+(?:[\\w."]+\\.)?["\`\\[]?${escaped}["\`\\]]?\\b`,
      "i",
    );

    const readers: Unit[] = [];
    const writers: Unit[] = [];
    for (const app of appUnits) {
      const isDirectCall = app.calls.includes(sqlUnit.name);
      const body = stripCommentsAndStrings(app.body, /\.py$/i.test(app.path), { keepStrings: true });
      if (writeRe.test(body)) writers.push(app);
      if (readRe.test(body) || isDirectCall) readers.push(app);
    }

    if (readers.length > 0 || writers.length > 0) {
      out.push({ sqlUnit, readers, writers });
    }
  }

  return out;
}
