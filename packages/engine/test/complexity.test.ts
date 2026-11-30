import { describe, it, expect } from "vitest";
import { buildGraph, estimateComplexity, indexFile, propagateComplexity } from "../src/index.js";

describe("estimateComplexity", () => {
  it("reports O(1) time and O(1) space for straight-line code and ignores loops in comments/strings", async () => {
    const src = `function greet(name: string) {
  // for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) {} }
  const msg = "while (true) { await db.query(); }";
  return msg + name;
}`;
    const [u] = await indexFile({ path: "a.ts", source: src, lang: "typescript" });
    const c = estimateComplexity(u!);
    expect(c.maxLoopDepth).toBe(0);
    expect(c.estimatedTime).toBe("O(1)");
    expect(c.estimatedSpace).toBe("O(1)");
    expect(c.perfFlags).toEqual([]);
  });

  it("detects nested loops as O(n^2) and flags nested-loop", async () => {
    const src = `function pairs(xs: number[]) {
  let sum = 0;
  for (let i = 0; i < xs.length; i++) {
    for (let j = 0; j < xs.length; j++) {
      sum += xs[i]! * xs[j]!;
    }
  }
  return sum;
}`;
    const [u] = await indexFile({ path: "a.ts", source: src, lang: "typescript" });
    const c = estimateComplexity(u!);
    expect(c.maxLoopDepth).toBe(2);
    expect(c.estimatedTime).toBe("O(n^2)");
    expect(c.perfFlags).toContain("nested-loop");
  });

  it("detects N+1 sequential await I/O and spread-in-loop allocations", async () => {
    const src = `async function loadUsers(ids: string[]) {
  let out: unknown[] = [];
  for (const id of ids) {
    const user = await fetch("/users/" + id);
    out = [...out, user];
  }
  return out;
}`;
    const [u] = await indexFile({ path: "a.ts", source: src, lang: "typescript" });
    const c = estimateComplexity(u!);
    expect(c.estimatedTime).toBe("O(n^2)");
    expect(c.estimatedSpace).toBe("O(n^2+)");
    expect(c.perfFlags).toContain("n-plus-one");
    expect(c.perfFlags).toContain("spread-in-loop");
  });

  it("detects sort-in-loop and recursion", async () => {
    const src = `function sortGroups(groups: number[][]) {
  return groups.map((g) => g.sort((a, b) => a - b));
}
function fib(n: number): number {
  if (n <= 1) return n;
  return fib(n - 1) + fib(n - 2);
}`;
    const units = await indexFile({ path: "a.ts", source: src, lang: "typescript" });
    const sortFn = estimateComplexity(units[0]!);
    expect(sortFn.perfFlags).toContain("sort-in-loop");
    expect(sortFn.estimatedTime).toBe("O(n^2 log n)");

    const fibFn = estimateComplexity(units[1]!);
    expect(fibFn.hasRecursion).toBe(true);
    expect(fibFn.perfFlags).toContain("recursion");
  });

  it("propagates callee complexity across the call graph safely even with cycles", async () => {
    const src = `function leafQuadratic(xs: number[]) {
  for (const a of xs) {
    for (const b of xs) {
      void (a + b);
    }
  }
}
function caller(xs: number[]) {
  leafQuadratic(xs);
}
function ping(n: number) { if (n > 0) pong(n - 1); }
function pong(n: number) { if (n > 0) ping(n - 1); }`;
    const units = await indexFile({ path: "a.ts", source: src, lang: "typescript" });
    const graph = buildGraph(units);
    const eff = propagateComplexity(graph);
    expect(eff.get("a.ts#caller")?.local.estimatedTime).toBe("O(1)");
    expect(eff.get("a.ts#caller")?.effectiveTime).toBe("O(n^2)");
    expect(eff.get("a.ts#ping")?.effectiveTime).toBeDefined();
  });

  it("handles Python functions containing dict literals without breaking indent-based loop tracking", async () => {
    const py = `def build_matrix(rows):
    out = {"ok": True}
    for r in rows:
        for c in r:
            out[c] = 1
    return out
`;
    const [u] = await indexFile({ path: "a.py", source: py, lang: "python" });
    const c = estimateComplexity(u!);
    expect(c.maxLoopDepth).toBe(2);
    expect(c.estimatedTime).toBe("O(n^2)");
    expect(c.perfFlags).toContain("nested-loop");
  });

  it("handles brace-less single-line JS/TS arrow functions without falling into Python indent mode", async () => {
    const src = `const nested = (xs: number[][]) =>
  xs.map((row) =>
  row.map((cell) => cell * 2));`;
    const [u] = await indexFile({ path: "a.ts", source: src, lang: "typescript" });
    const c = estimateComplexity(u!);
    expect(c.maxLoopDepth).toBe(2);
    expect(c.estimatedTime).toBe("O(n^2)");
    expect(c.perfFlags).toContain("nested-loop");
  });
});
