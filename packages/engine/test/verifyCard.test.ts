import { describe, it, expect } from "vitest";
import { buildGraph, verifyCard, type Card, type Unit } from "../src/index.js";

const unit = (name: string, calls: string[] = [], path = "src/a.ts"): Unit => ({
  id: `${path}#${name}`, name, qualifiedName: name, kind: "function", path,
  startLine: 1, endLine: 5, bodyHash: "h", exported: true, calls, body: "",
});
const units = [unit("main", ["work"]), unit("work", ["leaf"], "src/b.ts"), unit("leaf", [], "src/c.ts"), unit("other", [], "src/d.ts")];
const graph = buildGraph(units);
const card = (relations: Card["relations"]): Card => ({
  summary: "s", purpose: "p", problemSolved: "q", sideEffects: [], relations, criticalityReason: "r",
  gotchas: [], confidence: 0.9,
});
const work = units[1]!;

describe("verifyCard", () => {
  it("accepts relations that match the real call graph", () => {
    const c = card([
      { unit: "src/c.ts#leaf", role: "calls", note: "n" },
      { unit: "src/a.ts#main", role: "calledBy", note: "n" },
    ]);
    expect(verifyCard(c, work, graph)).toEqual([]);
  });
  it("flags a claimed callee or caller the index does not back up", () => {
    const c = card([
      { unit: "src/d.ts#other", role: "calls", note: "n" },
      { unit: "src/c.ts#leaf", role: "calledBy", note: "n" },
    ]);
    expect(verifyCard(c, work, graph).map((p) => [p.relation.unit, p.problem])).toEqual([
      ["src/d.ts#other", "not-a-callee"],
      ["src/c.ts#leaf", "not-a-caller"],
    ]);
  });
});
