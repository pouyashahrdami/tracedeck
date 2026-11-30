import { getGraphUnit, type Graph } from "./graph.js";
import type { Unit } from "./types.js";

export type TimeComplexity =
  | "O(1)"
  | "O(n)"
  | "O(n log n)"
  | "O(n^2)"
  | "O(n^2 log n)"
  | "O(n^3+)";

export type SpaceComplexity = "O(1)" | "O(n)" | "O(n^2+)";

export type PerfFlag =
  | "nested-loop"
  | "sort-in-loop"
  | "spread-in-loop"
  | "n-plus-one"
  | "sync-io"
  | "recursion";

export interface ComplexityReport {
  maxLoopDepth: number;
  hasSort: boolean;
  hasRecursion: boolean;
  estimatedTime: TimeComplexity;
  estimatedSpace: SpaceComplexity;
  perfFlags: PerfFlag[];
}

export interface EffectiveComplexity {
  local: ComplexityReport;
  effectiveTime: TimeComplexity;
  effectiveSpace: SpaceComplexity;
}

const TIME_RANK: Record<TimeComplexity, number> = {
  "O(1)": 0,
  "O(n)": 1,
  "O(n log n)": 2,
  "O(n^2)": 3,
  "O(n^2 log n)": 4,
  "O(n^3+)": 5,
};

const SPACE_RANK: Record<SpaceComplexity, number> = {
  "O(1)": 0,
  "O(n)": 1,
  "O(n^2+)": 2,
};

const LOOP_HEAD_RE = /\b(for|while|do)\b|\.(forEach|map|filter|reduce|flatMap|some|every|find)\s*\(/;
const SORT_RE = /\.sort\s*\(|\bsorted\s*\(/;
const SPREAD_RE = /\[\s*\.\.\.|\{\s*\.\.\.|\.concat\s*\(/;
const ALLOC_RE = /\bnew\s+(Array|Map|Set|Uint8Array|Int32Array|Buffer)\b|\.(push|append|extend)\s*\(|Buffer\.alloc/;
const IO_AWAIT_RE = /\bawait\b[\s\S]*\b(fetch|query|execute|findOne|findMany|findUnique|select|insert|update|delete|readFile|writeFile|axios|request|get|post|put)\b/i;
const SYNC_IO_RE = /\b(readFileSync|writeFileSync|execSync|spawnSync|readdirSync|statSync)\b/;

/** Replace comments and (by default) string literal contents with spaces so keyword scans ignore prose. */
export function stripCommentsAndStrings(
  source: string,
  isPython: boolean,
  options?: { keepStrings?: boolean },
): string {
  const keepStrings = options?.keepStrings ?? false;
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (!isPython && ch === "/" && next === "/") {
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (!isPython && ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i++;
      }
      if (i < n) { out += "  "; i += 2; }
      continue;
    }
    if (isPython && ch === "#") {
      while (i < n && source[i] !== "\n") { out += " "; i++; }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      out += q;
      i++;
      while (i < n && source[i] !== q) {
        if (source[i] === "\\") {
          out += keepStrings ? source.slice(i, i + 2) : "  ";
          i += 2;
          continue;
        }
        out += keepStrings || source[i] === "\n" ? source[i]! : " ";
        i++;
      }
      if (i < n) { out += q; i++; }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function maxTime(a: TimeComplexity, b: TimeComplexity): TimeComplexity {
  return TIME_RANK[a] >= TIME_RANK[b] ? a : b;
}

function maxSpace(a: SpaceComplexity, b: SpaceComplexity): SpaceComplexity {
  return SPACE_RANK[a] >= SPACE_RANK[b] ? a : b;
}

const complexityCache = new WeakMap<object, ComplexityReport>();

/**
 * Deterministic static Time/Space complexity & perf-hotspot estimator.
 * Scans comment/string-stripped lines tracking loop nesting depth.
 */
export function estimateComplexity(unit: Pick<Unit, "id" | "name" | "body" | "calls">): ComplexityReport {
  const hit = complexityCache.get(unit);
  if (hit) return hit;

  const isPython = /\.py#/i.test(unit.id);
  const clean = stripCommentsAndStrings(unit.body, isPython);
  const lines = clean.split("\n");

  let maxLoopDepth = 0;
  let hasSort = false;
  let sortInLoop = false;
  let spreadInLoop = false;
  let nPlusOne = false;
  let hasAlloc = false;
  let allocInLoop = false;
  let hasSyncIo = false;

  // Track active loop scopes using brace depth (for C-style) or indent (for Python).
  const isBraceLang = !isPython && !/\.sql#/i.test(unit.id);
  const loopStack: number[] = [];
  let braceDepth = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const indent = isBraceLang ? 0 : line.length - line.trimStart().length;
    if (!isBraceLang) {
      while (loopStack.length > 0 && indent <= loopStack[loopStack.length - 1]!) {
        loopStack.pop();
      }
    }

    const isLoopLine = LOOP_HEAD_RE.test(trimmed);
    if (isLoopLine) {
      loopStack.push(isBraceLang ? braceDepth : indent);
      if (loopStack.length > maxLoopDepth) maxLoopDepth = loopStack.length;
    }

    const inLoop = loopStack.length > 0;
    if (SORT_RE.test(trimmed)) {
      hasSort = true;
      if (inLoop) sortInLoop = true;
    }
    if (inLoop && SPREAD_RE.test(trimmed)) spreadInLoop = true;
    if (inLoop && IO_AWAIT_RE.test(trimmed)) nPlusOne = true;
    if (ALLOC_RE.test(trimmed)) {
      hasAlloc = true;
      if (inLoop) allocInLoop = true;
    }
    if (SYNC_IO_RE.test(trimmed)) hasSyncIo = true;

    if (isBraceLang) {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === "{") braceDepth++;
        else if (line[i] === "}") {
          braceDepth = Math.max(0, braceDepth - 1);
          while (loopStack.length > 0 && braceDepth <= loopStack[loopStack.length - 1]!) {
            loopStack.pop();
          }
        }
      }
    }
  }

  const hasRecursion = unit.calls.includes(unit.name);
  const perfFlags: PerfFlag[] = [];
  if (maxLoopDepth >= 2) perfFlags.push("nested-loop");
  if (sortInLoop) perfFlags.push("sort-in-loop");
  if (spreadInLoop) perfFlags.push("spread-in-loop");
  if (nPlusOne) perfFlags.push("n-plus-one");
  if (hasSyncIo) perfFlags.push("sync-io");
  if (hasRecursion) perfFlags.push("recursion");

  let estimatedTime: TimeComplexity = "O(1)";
  if (maxLoopDepth >= 3) estimatedTime = "O(n^3+)";
  else if (sortInLoop) estimatedTime = "O(n^2 log n)";
  else if (maxLoopDepth === 2 || spreadInLoop) estimatedTime = "O(n^2)";
  else if (hasSort) estimatedTime = "O(n log n)";
  else if (maxLoopDepth === 1 || hasRecursion) estimatedTime = "O(n)";

  let estimatedSpace: SpaceComplexity = "O(1)";
  if (spreadInLoop || (maxLoopDepth >= 2 && allocInLoop)) estimatedSpace = "O(n^2+)";
  else if (hasAlloc || hasRecursion || allocInLoop) estimatedSpace = "O(n)";

  const report: ComplexityReport = {
    maxLoopDepth,
    hasSort,
    hasRecursion,
    estimatedTime,
    estimatedSpace,
    perfFlags,
  };
  complexityCache.set(unit, report);
  return report;
}

/** Propagate worst-case Time/Space complexity up the call graph (cycle-safe). */
export function propagateComplexity(graph: Graph): Map<string, EffectiveComplexity> {
  const result = new Map<string, EffectiveComplexity>();
  const visiting = new Set<string>();

  const visit = (id: string): EffectiveComplexity | undefined => {
    const existing = result.get(id);
    if (existing) return existing;

    const u = getGraphUnit(graph, id);
    if (!u || u.kind === "class") return undefined;

    const local = estimateComplexity(u);
    if (visiting.has(id)) {
      return { local, effectiveTime: local.estimatedTime, effectiveSpace: local.estimatedSpace };
    }

    visiting.add(id);
    let effTime = local.estimatedTime;
    let effSpace = local.estimatedSpace;
    for (const callee of graph.calleesOf(id)) {
      const child = visit(callee.id);
      if (child) {
        effTime = maxTime(effTime, child.effectiveTime);
        effSpace = maxSpace(effSpace, child.effectiveSpace);
      }
    }
    visiting.delete(id);

    const entry: EffectiveComplexity = { local, effectiveTime: effTime, effectiveSpace: effSpace };
    result.set(id, entry);
    return entry;
  };

  for (const u of graph.units) {
    if (u.kind !== "class") visit(u.id);
  }
  return result;
}

export function complexityRank(t: TimeComplexity): number {
  return TIME_RANK[t];
}
