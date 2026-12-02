import { describe, expect, it } from "vitest";
import {
  buildFolderTree,
  computeCoverage,
  findUnitAtCursor,
  groupByEffect,
  groupUnitsByFile,
  LENS_LABELS,
  rankByComplexity,
  searchUnits,
  attentionGroups,
} from "../src/sidebarCore.js";
import { buildGraph, type Unit } from "../../engine/src/index.js";

function makeUnit(partial: Partial<Unit> & Pick<Unit, "id" | "name" | "path">): Unit {
  return {
    qualifiedName: partial.name,
    kind: "function",
    startLine: 1,
    endLine: 10,
    bodyHash: "h1",
    exported: true,
    calls: [],
    body: `function ${partial.name}() {}`,
    ...partial,
  };
}

describe("sidebarCore", () => {
  const units: Unit[] = [
    makeUnit({ id: "a#f1", name: "f1", path: "src/a.ts", startLine: 10 }),
    makeUnit({ id: "a#f2", name: "f2", path: "src/a.ts", startLine: 2 }),
    makeUnit({ id: "b#g1", name: "g1", path: "src/b.ts", startLine: 1 }),
    makeUnit({ id: "b#g2", name: "g2", path: "src/b.ts", startLine: 20 }),
  ];

  const statusMap = new Map<string, { status: "explained" | "stale" | "unexplained"; summary?: string }>([
    ["a#f1", { status: "explained", summary: "ok" }],
    ["a#f2", { status: "stale", summary: "old" }],
    ["b#g1", { status: "unexplained" }],
    ["b#g2", { status: "unexplained" }],
  ]);

  const getStatus = (u: Unit) => statusMap.get(u.id) ?? { status: "unexplained" as const };

  it("computes coverage counts and percentage", () => {
    expect(computeCoverage(units, getStatus)).toEqual({
      explained: 1,
      stale: 1,
      unexplained: 2,
      total: 4,
      percent: 25,
    });
  });

  it("groups by file sorted by path/line and filters by status", () => {
    const all = groupUnitsByFile(units, getStatus, "all");
    expect(all.map((g) => g.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(all[0].units.map((e) => e.unit.name)).toEqual(["f2", "f1"]);
    expect(all[0]).toMatchObject({ explained: 1, stale: 1, total: 2 });

    const staleOnly = groupUnitsByFile(units, getStatus, "stale");
    expect(staleOnly).toHaveLength(1);
    expect(staleOnly[0].path).toBe("src/a.ts");
    expect(staleOnly[0].units.map((e) => e.unit.name)).toEqual(["f2"]);
  });

  it("builds a compacted folder tree with aggregated counts and folders before files", () => {
    const deepUnits: Unit[] = [
      makeUnit({ id: "u1", name: "u1", path: "packages/vscode/src/a.ts", startLine: 1 }),
      makeUnit({ id: "u2", name: "u2", path: "packages/vscode/src/nested/b.ts", startLine: 1 }),
      makeUnit({ id: "u3", name: "u3", path: "README.ts", startLine: 1 }),
    ];
    const groups = groupUnitsByFile(
      deepUnits,
      (u) => (u.id === "u1" ? { status: "explained", summary: "ok" } : { status: "unexplained" }),
      "all",
    );
    const tree = buildFolderTree(groups);
    expect(tree.map((n) => (n.kind === "folder" ? `dir:${n.name}` : `file:${n.group.path}`))).toEqual([
      "dir:packages/vscode/src",
      "file:README.ts",
    ]);
    const topDir = tree[0];
    expect(topDir.kind).toBe("folder");
    if (topDir.kind === "folder") {
      expect(topDir.explained).toBe(1);
      expect(topDir.total).toBe(2);
      expect(topDir.children.map((c) => (c.kind === "folder" ? `dir:${c.name}` : `file:${c.group.path}`))).toEqual([
        "dir:nested",
        "file:packages/vscode/src/a.ts",
      ]);
    }
  });

  it("finds the innermost non-class unit at a cursor line", () => {
    const sample: Unit[] = [
      makeUnit({ id: "cls", name: "MyClass", kind: "class", path: "src/a.ts", startLine: 1, endLine: 50 }),
      makeUnit({ id: "outer", name: "outer", path: "src/a.ts", startLine: 5, endLine: 30 }),
      makeUnit({ id: "inner", name: "inner", path: "src/a.ts", startLine: 10, endLine: 18 }),
    ];
    expect(findUnitAtCursor(sample, "src/a.ts", 12)?.id).toBe("inner");
    expect(findUnitAtCursor(sample, "src/a.ts", 6)?.id).toBe("outer");
    expect(findUnitAtCursor(sample, "src/a.ts", 2)).toBeUndefined();
  });

  it("searches units by name, path, summary, and effects with exact matches ranked first", () => {
    const sample: Unit[] = [
      makeUnit({ id: "u1", name: "saveUser", path: "src/db/users.ts", body: "function saveUser() { db.query('insert'); }" }),
      makeUnit({ id: "u2", name: "saveUserProfile", path: "src/api/profile.ts", body: "function saveUserProfile() {}" }),
      makeUnit({ id: "u3", name: "fetchUsers", path: "src/api/users.ts", body: "function fetchUsers() { fetch('/users'); }" }),
    ];
    const g = buildGraph(sample);
    const hits = searchUnits(sample, "saveUser", getStatus, g, (u) => (u.id === "u1" ? ["database"] : []));
    expect(hits.map((h) => h.unit.id)).toEqual(["u1", "u2"]);

    const dbHits = searchUnits(sample, "database", getStatus, g, (u) => (u.id === "u1" ? ["database"] : []));
    expect(dbHits.map((h) => h.unit.id)).toEqual(["u1"]);
  });

  it("keeps the exact name first and honours the limit when thousands of functions match", () => {
    const sample: Unit[] = Array.from({ length: 5000 }, (_, i) => makeUnit({ id: `u${i}`, name: `handler${i}`, path: `src/h${i}.ts` }));
    sample.push(makeUnit({ id: "exact", name: "handler", path: "src/exact.ts" }));
    const hits = searchUnits(sample, "handler", getStatus, buildGraph(sample));
    expect(hits).toHaveLength(30);
    expect(hits[0]!.unit.id).toBe("exact");
  });

  it("supports effect: and path: filters with aliases", () => {
    const sample: Unit[] = [
      makeUnit({ id: "u1", name: "saveUser", path: "src/db/user.ts" }),
      makeUnit({ id: "u2", name: "saveCart", path: "src/web/cart.ts" }),
    ];
    const g = buildGraph(sample);
    const eff = (u: Unit) => (u.id === "u1" ? ["database"] : []);
    expect(searchUnits(sample, "effect:db", getStatus, g, eff).map((h) => h.unit.id)).toEqual(["u1"]);
    expect(searchUnits(sample, "save path:web", getStatus, g, eff).map((h) => h.unit.id)).toEqual(["u2"]);
    expect(searchUnits(sample, "effect:db path:web", getStatus, g, eff)).toEqual([]);
  });

  it("groups units by detected signals and card effects", () => {
    const sample: Unit[] = [
      makeUnit({ id: "u1", name: "queryOrders", path: "src/orders.ts", body: "function queryOrders() { prisma.order.findMany(); }" }),
      makeUnit({ id: "u2", name: "callStripe", path: "src/pay.ts", body: "function callStripe() { fetch('https://api.stripe.com'); }" }),
      makeUnit({ id: "u3", name: "pureAdd", path: "src/math.ts", body: "function pureAdd(a, b) { return a + b; }" }),
    ];
    const g = buildGraph(sample);
    const buckets = groupByEffect(sample, g, getStatus);
    expect(buckets.map((b) => b.effect)).toEqual(["database", "network", "payment"]);
    expect(buckets[0]!.units.map((u) => u.unit.id)).toEqual(["u1"]);
    expect(buckets[1]!.units.map((u) => u.unit.id)).toEqual(["u2"]);
  });
});

describe("attentionGroups", () => {
  const mk = (name: string): Unit => ({
    id: `a.ts#${name}`, name, qualifiedName: name, kind: "function", path: "a.ts",
    startLine: 0, endLine: 1, bodyHash: "h", exported: false, calls: [], body: "",
  });
  it("splits stale cards from high-risk unexplained code and ignores the rest", () => {
    const [a, b, c, d] = [mk("a"), mk("b"), mk("c"), mk("d")] as [Unit, Unit, Unit, Unit];
    const status = (u: Unit) => ({ status: u === a ? ("stale" as const) : u === d ? ("explained" as const) : ("unexplained" as const) });
    const level = (u: Unit) => (u === b ? ("HIGH" as const) : ("LOW" as const));
    const g = attentionGroups([a, b, c, d], status, level);
    expect(g.stale).toEqual([a]);
    expect(g.risky).toEqual([b]);
  });
});

describe("rankByComplexity", () => {
  it("ranks non-trivial complexity & perf-flagged units highest and omits O(1) clean units", () => {
    const sample: Unit[] = [
      makeUnit({ id: "u1", name: "simple", body: "function simple() { return 1; }" }),
      makeUnit({ id: "u2", name: "nPlusOne", body: "async function nPlusOne(xs) {\n  for (const x of xs) {\n    await fetch('/x');\n  }\n}" }),
      makeUnit({ id: "u3", name: "nested", body: "function nested(xs) {\n  for (const a of xs) {\n    for (const b of xs) {}\n  }\n}" }),
    ];
    expect(LENS_LABELS.complexity).toBe("Complexity & perf");
    const ranked = rankByComplexity(sample);
    expect(ranked.map((r) => r.unit.id)).toEqual(["u3", "u2"]);
  });
});
