import { describe, expect, it } from "vitest";
import { computeCoverage, groupUnitsByFile } from "../src/sidebarCore.js";
import type { Unit } from "../../engine/src/index.js";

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
});
