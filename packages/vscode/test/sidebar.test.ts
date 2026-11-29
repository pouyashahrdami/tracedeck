import { describe, expect, it } from "vitest";
import {
  buildFolderTree,
  computeCoverage,
  findUnitAtCursor,
  groupUnitsByFile,
} from "../src/sidebarCore.js";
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
});
