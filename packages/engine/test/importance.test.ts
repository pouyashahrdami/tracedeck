import { describe, it, expect } from "vitest";
import { buildGraph, rankImportance, type Unit } from "../src/index.js";

const mk = (path: string, name: string, calls: string[]) =>
  ({ id: `${path}#${name}`, name, qualifiedName: name, kind: "function", path, startLine: 0, endLine: 1, bodyHash: "", exported: true, calls, body: "" }) as Unit;

describe("rankImportance", () => {
  it("prefers what important code leans on over what many leaves touch", () => {
    // 'util' has 5 callers that nothing calls; 'core' has 1 caller, but that caller is itself called by 4 functions.
    const units = [
      mk("u.ts", "util", []),
      ...[1, 2, 3, 4, 5].map((i) => mk(`l${i}.ts`, `leaf${i}`, ["util"])),
      mk("c.ts", "core", []),
      mk("m.ts", "mid", ["core"]),
      ...[1, 2, 3, 4].map((i) => mk(`x${i}.ts`, `top${i}`, ["mid"])),
    ];
    const r = rankImportance(buildGraph(units), { limit: 3 }).map((x) => x.unit.name);
    expect(r[0]).toBe("util");
    expect(r).toContain("core");
    expect(r).toContain("mid");
  });

  it("focus pulls the ranking toward the area", () => {
    const units = [mk("a/x.ts", "ax", ["shared"]), mk("b/y.ts", "by", ["other"]), mk("s.ts", "shared", []), mk("o.ts", "other", [])];
    const g = buildGraph(units);
    expect(rankImportance(g, { focus: (u) => u.path.startsWith("a/"), limit: 4 }).map((x) => x.unit.name).indexOf("shared")).toBeLessThan(
      rankImportance(g, { focus: (u) => u.path.startsWith("b/"), limit: 4 }).map((x) => x.unit.name).indexOf("shared"),
    );
  });

  it("copes with cycles, self-isolated units and an empty graph", () => {
    expect(rankImportance(buildGraph([]))).toEqual([]);
    const r = rankImportance(buildGraph([mk("a.ts", "a", ["b"]), mk("b.ts", "b", ["a"]), mk("c.ts", "c", [])]));
    expect(r.reduce((s, x) => s + x.score, 0)).toBeCloseTo(1, 5);
  });
});
