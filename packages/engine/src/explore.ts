import path from "node:path";
import { findCycles, findDeadCode } from "./analyze.js";
import { scoreCriticality } from "./criticality.js";
import { detectEntryPoints } from "./flow.js";
import { getGraphUnit, type Graph } from "./graph.js";
import { traceFlow } from "./flow.js";
import { rankImportance } from "./importance.js";
import { computeSignals } from "./signals.js";
import { TEST_PATH } from "./sourceFiles.js";
import type { Unit } from "./types.js";

const loc = (u: Unit) => `${u.path}:${u.startLine + 1}`;
const fmt = (u: Unit, note?: string) => `- \`${u.qualifiedName}\` (${loc(u)})${note ? `: ${note}` : ""}`;
const fns = (graph: Graph) => graph.units.filter((u) => u.kind !== "class");

/** `--focus` is a file, a folder prefix, or a function name; a unit is in focus when its path starts with it or its name equals it. */
const focusMatcher = (focus?: string) => {
  if (!focus) return undefined;
  const prefix = focus.replace(/^\.?\/+/, "");
  return (u: Unit) => u.path === prefix || u.path.startsWith(prefix.endsWith("/") ? prefix : prefix + "/") || u.qualifiedName === focus || u.name === focus;
};

/** Folder at `depth` path segments (`packages/engine/src/x.ts` at 2 -> `packages/engine`); root files group under `.`. */
function folderOf(p: string, depth: number): string {
  const dirs = path.posix.dirname(p).split("/").filter((s) => s && s !== ".");
  return dirs.slice(0, depth).join("/") || ".";
}

/**
 * Pick the depth that splits the repo into a useful number of areas: a monorepo's `packages/` alone says nothing,
 * so go one level deeper while one folder holds almost everything.
 */
function areaDepth(files: string[]): number {
  for (let depth = 1; depth < 4; depth++) {
    const counts = new Map<string, number>();
    for (const f of files) {
      const k = folderOf(f, depth);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    if (counts.size >= 4 || [...counts.values()].every((n) => n < files.length * 0.9)) return depth;
  }
  return 3;
}

/** Orientation for a codebase too big to read: areas, entry points, what everything leans on, what is risky. */
export function buildMapMarkdown(graph: Graph, limit = 8, focus?: string): string {
  const all = fns(graph);
  const files = [...new Set(graph.units.map((u) => u.path))];
  const tests = files.filter((f) => TEST_PATH.test(f)).length;
  const out = ["# Codebase map", "", `${all.length} functions in ${files.length} files (${tests} test files).`];

  const depth = areaDepth(files.filter((f) => !TEST_PATH.test(f)));
  const areas = new Map<string, { files: Set<string>; fns: number; out: Map<string, number> }>();
  for (const u of all) {
    if (TEST_PATH.test(u.path)) continue;
    const key = folderOf(u.path, depth);
    const a = areas.get(key) ?? { files: new Set(), fns: 0, out: new Map() };
    a.files.add(u.path);
    a.fns++;
    for (const c of graph.calleesOf(u.id)) {
      const to = folderOf(c.path, depth);
      if (to !== key && !TEST_PATH.test(c.path)) a.out.set(to, (a.out.get(to) ?? 0) + 1);
    }
    areas.set(key, a);
  }
  if (areas.size) {
    out.push("", "## Areas", "Each line: folder, size, and the other areas it calls into most.");
    for (const [dir, a] of [...areas].sort((x, y) => y[1].fns - x[1].fns).slice(0, limit * 2)) {
      const deps = [...a.out].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 5).map(([d]) => d); // heaviest dependencies first
      out.push(`- \`${dir}/\`: ${a.fns} functions in ${a.files.size} files${deps.length ? `; uses ${deps.map((d) => `\`${d}/\``).join(", ")}` : ""}`);
    }
  }

  const entries = detectEntryPoints(graph, graph.units, limit);
  if (entries.length) out.push("", "## Entry points", ...entries.map((e) => fmt(e.unit, e.reason)));
  const important = rankImportance(graph, { limit, focus: focusMatcher(focus) });
  if (important.length) out.push("", focus ? `## What matters around \`${focus}\`` : "## What everything leans on", ...important.map((h) => fmt(h.unit, `${graph.callersOf(h.unit.id).length} callers, ${graph.calleesOf(h.unit.id).length} callees`)));

  const risky = all
    .map((u) => ({ u, c: scoreCriticality(computeSignals(u, graph)) }))
    .filter((x) => x.c.level === "HIGH")
    .sort((a, b) => b.c.score - a.c.score)
    .slice(0, limit);
  if (risky.length) out.push("", "## Handle with care", ...risky.map((x) => fmt(x.u, `${x.c.score}, ${x.c.reasons.slice(0, 2).join("; ")}`)));

  const cycles = findCycles(graph);
  const dead = findDeadCode(graph);
  out.push("", "## Health", `- ${cycles.fileCycles.length} file cycles, ${cycles.unitCycles.length} function cycles (\`tracedeck cycles\`)`, `- ${dead.unreferencedInternal.length} functions nothing calls, ${dead.unusedExports.length} unused exports (\`tracedeck dead\`)`);
  return out.join("\n") + "\n";
}

/** Rank functions for a text query: exact name, then prefix, substring, qualified name, path. Case-insensitive; camelCase and snake_case words match too. */
export function searchUnits(graph: Graph, query: string, limit = 20): Unit[] {
  const q = query.toLowerCase().replace(/[\s_-]+/g, "");
  if (!q) return [];
  const scored: { u: Unit; score: number }[] = [];
  for (const u of fns(graph)) {
    const name = u.name.toLowerCase().replace(/_/g, "");
    const qn = u.qualifiedName.toLowerCase().replace(/_/g, "");
    const score = name === q ? 100 : name.startsWith(q) ? 80 : name.includes(q) ? 60 : qn.includes(q) ? 50 : u.path.toLowerCase().replace(/[_-]/g, "").includes(q) ? 30 : 0;
    if (score) scored.push({ u, score: score + Math.min(9, graph.callersOf(u.id).length / 2) });
  }
  return scored.sort((a, b) => b.score - a.score || a.u.id.localeCompare(b.u.id)).slice(0, limit).map((s) => s.u);
}

export function formatSearch(graph: Graph, query: string, limit = 20): string {
  const hits = searchUnits(graph, query, limit);
  if (!hits.length) return `No function matches "${query}".\n`;
  return [`# Functions matching "${query}"`, "", ...hits.map((u) => fmt(u, `${graph.callersOf(u.id).length} callers, ${graph.calleesOf(u.id).length} callees`))].join("\n") + "\n";
}

export function formatHubs(graph: Graph, limit = 20): string {
  const ranked = rankImportance(graph, { limit });
  return ["# Most important functions", "Ranked by PageRank over the call graph: what important code calls, not just what is called most.", "", ...ranked.map((h) => fmt(h.unit, `${graph.callersOf(h.unit.id).length} callers, ${graph.calleesOf(h.unit.id).length} callees`))].join("\n") + "\n";
}

export function formatDead(graph: Graph, limit = 50): string {
  const d = findDeadCode(graph);
  const section = (title: string, list: Unit[]) => (list.length ? ["", `## ${title} (${list.length})`, ...list.slice(0, limit).map((u) => fmt(u)), ...(list.length > limit ? [`- ... ${list.length - limit} more`] : [])] : []);
  return [
    "# Unreferenced functions",
    "The call graph links by name and cannot see reflection, framework wiring or dynamic dispatch: check before deleting.",
    ...section("Nothing calls these (internal)", d.unreferencedInternal),
    ...section("Exported but never called in this repo", d.unusedExports),
  ].join("\n") + "\n";
}

export function formatCycles(graph: Graph, limit = 20): string {
  const c = findCycles(graph);
  const list = (title: string, groups: string[][]) =>
    groups.length ? ["", `## ${title} (${groups.length})`, ...groups.slice(0, limit).map((g) => `- ${g.slice(0, 8).map((x) => `\`${x}\``).join(" <-> ")}${g.length > 8 ? ` (+${g.length - 8} more)` : ""}`)] : [];
  const body = [...list("File cycles", c.fileCycles), ...list("Function cycles", c.unitCycles)];
  return ["# Circular dependencies", ...(body.length ? body : ["", "None found."])].join("\n") + "\n";
}

/** Shortest chain of calls from one function to another (breadth first), or undefined when the graph has none. */
export function shortestCallPath(graph: Graph, fromId: string, toId: string): Unit[] | undefined {
  const from = getGraphUnit(graph, fromId);
  if (!from) return undefined;
  const prev = new Map<string, string | undefined>([[fromId, undefined]]);
  const queue = [fromId];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (id === toId) break;
    for (const next of graph.calleesOf(id)) {
      if (prev.has(next.id)) continue;
      prev.set(next.id, id);
      queue.push(next.id);
    }
  }
  if (!prev.has(toId)) return undefined;
  const chain: Unit[] = [];
  for (let id: string | undefined = toId; id !== undefined; id = prev.get(id)) chain.push(getGraphUnit(graph, id)!);
  return chain.reverse();
}

export function formatPath(graph: Graph, from: Unit, to: Unit): string {
  const chain = shortestCallPath(graph, from.id, to.id);
  if (!chain) return `No call path from \`${from.qualifiedName}\` to \`${to.qualifiedName}\` (calls link by name, so dynamic dispatch can hide one).\n`;
  return [`# ${from.qualifiedName} reaches ${to.qualifiedName} in ${chain.length - 1} call${chain.length === 2 ? "" : "s"}`, "", ...chain.map((u, i) => `${i + 1}. \`${u.qualifiedName}\` (${loc(u)})`)].join("\n") + "\n";
}

/** Indented call tree below (or above, with `up`) a function. A repeat is marked `(again)` instead of expanded. */
export function formatFlow(graph: Graph, start: Unit, up: boolean, depth = 3): string {
  const t = traceFlow(graph, start.id, { direction: up ? "upstream" : "downstream", maxDepth: depth, maxSteps: 80 });
  const lines = t.steps.slice(1).map((s) => `${"  ".repeat(s.depth - 1)}- \`${s.unit.qualifiedName}\` (${loc(s.unit)})${s.cycle ? " (cycle)" : ""}`);
  return [`# ${up ? "Who reaches" : "What runs from"} ${start.qualifiedName}`, "", ...(lines.length ? lines : ["Nothing."]), ...(t.truncated ? ["", "(truncated at 80 lines; use `path <from> <to>` or `blast` to narrow)"] : [])].join("\n") + "\n";
}
