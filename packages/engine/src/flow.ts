import { getGraphUnit, type Graph } from "./graph.js";
import { TEST_PATH } from "./sourceFiles.js";
import type { Unit } from "./types.js";

export interface EntryPoint {
  unit: Unit;
  reason: string;
  score: number;
}

export interface FlowStep {
  unit: Unit;
  depth: number;
  parentId?: string;
  cycle?: boolean;
}

export interface FlowTrace {
  startUnitId: string;
  direction: "downstream" | "upstream";
  steps: FlowStep[];
  truncated: boolean;
}

const ENTRY_NAME_RE = /^(main|__main__|activate|run|cli|serve|start|handler|bootstrap|app)$/i;
const ENTRY_DECORATOR_RE = /^@(?:app|router|bp|blueprint|click|command|typer|fastapi|flask|celery|task|scheduled)/i;

/** Detect likely execution entry points in a repository (roots, main/activate, route/CLI decorators). */
export function detectEntryPoints(graph: Graph, units: Unit[], limit = 8): EntryPoint[] {
  const entries: EntryPoint[] = [];

  for (const unit of units) {
    if (unit.kind === "class" || unit.name === "constructor" || TEST_PATH.test(unit.path)) continue;
    const callers = graph.callersOf(unit.id);
    const callees = graph.calleesOf(unit.id);
    let score = 0;
    const reasons: string[] = [];

    if (unit.name === "__main__") {
      score += 100;
      reasons.push("__main__");
    }
    if (unit.decorators?.some((d) => ENTRY_DECORATOR_RE.test(d))) {
      score += 80;
      reasons.push("route/cli");
    }
    if (ENTRY_NAME_RE.test(unit.name)) {
      score += 70;
      reasons.push("entry");
    }
    if (unit.exported && callers.length === 0 && callees.length > 0) {
      score += 50 + Math.min(callees.length, 6) * 5;
      if (reasons.length === 0) reasons.push("root");
    }

    if (score > 0) {
      entries.push({ unit, reason: reasons[0] ?? "entry", score });
    }
  }

  return entries
    .sort((a, b) => b.score - a.score || a.unit.qualifiedName.localeCompare(b.unit.qualifiedName))
    .slice(0, limit);
}

/** Trace a bounded downstream or upstream execution flow from a starting unit. */
export function traceFlow(
  graph: Graph,
  startUnitId: string,
  opts?: { direction?: "downstream" | "upstream"; maxDepth?: number; maxSteps?: number },
): FlowTrace {
  const direction = opts?.direction ?? "downstream";
  const maxDepth = opts?.maxDepth ?? 4;
  const maxSteps = opts?.maxSteps ?? 30;

  const start = getGraphUnit(graph, startUnitId);
  if (!start) return { startUnitId, direction, steps: [], truncated: false };

  const steps: FlowStep[] = [{ unit: start, depth: 0 }];
  const expanded = new Set<string>([start.id]);
  let truncated = false;

  const visit = (unit: Unit, depth: number, ancestry: Set<string>) => {
    if (depth >= maxDepth || truncated) return;
    const neighbors = direction === "downstream" ? graph.calleesOf(unit.id) : graph.callersOf(unit.id);

    for (const next of neighbors) {
      if (steps.length >= maxSteps) {
        truncated = true;
        return;
      }
      if (ancestry.has(next.id)) {
        steps.push({ unit: next, depth: depth + 1, parentId: unit.id, cycle: true });
        continue;
      }
      steps.push({ unit: next, depth: depth + 1, parentId: unit.id });
      if (expanded.has(next.id)) continue;
      expanded.add(next.id);
      const nextAncestry = new Set(ancestry);
      nextAncestry.add(next.id);
      visit(next, depth + 1, nextAncestry);
    }
  };

  visit(start, 0, new Set([start.id]));
  return { startUnitId, direction, steps, truncated };
}
