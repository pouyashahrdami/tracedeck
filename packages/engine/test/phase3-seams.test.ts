import { describe, expect, it } from "vitest";
import { buildGraph, buildFileGraph, rankHubs } from "../src/graph.js";
import { parseCard } from "../src/synthesize.js";
import type { Unit } from "../src/types.js";

function makeUnit(partial: Partial<Unit> & Pick<Unit, "id" | "name" | "path">): Unit {
  return {
    qualifiedName: partial.name,
    kind: "function",
    startLine: 1,
    endLine: 10,
    bodyHash: "hash",
    exported: true,
    calls: [],
    body: `function ${partial.name}() {}`,
    ...partial,
  };
}

describe("buildFileGraph", () => {
  it("aggregates cross-file calls, weights edges, and expands 2-hop neighbors", () => {
    const units: Unit[] = [
      makeUnit({ id: "u1", name: "entry", path: "src/cli.ts", calls: ["run", "format"] }),
      makeUnit({ id: "u2", name: "run", path: "src/core.ts", calls: ["readDb"] }),
      makeUnit({ id: "u3", name: "format", path: "src/core.ts", calls: [] }),
      makeUnit({ id: "u4", name: "readDb", path: "src/db.ts", calls: ["log"] }),
      makeUnit({ id: "u5", name: "log", path: "src/util.ts", calls: [] }),
    ];
    const graph = buildGraph(units);

    const g1 = buildFileGraph("src/core.ts", graph, 1);
    expect(g1).toBeDefined();
    expect(g1!.center).toBe("src/core.ts");
    expect(g1!.unitCount).toBe(2);
    expect(g1!.fedFrom).toEqual([{ file: "src/cli.ts", hop: 1, unitCount: 1 }]);
    expect(g1!.feedsInto).toEqual([{ file: "src/db.ts", hop: 1, unitCount: 1 }]);
    expect(g1!.edges).toEqual(
      expect.arrayContaining([
        { from: "src/cli.ts", to: "src/core.ts", weight: 2 },
        { from: "src/core.ts", to: "src/db.ts", weight: 1 },
      ]),
    );

    const g2 = buildFileGraph("src/core.ts", graph, 2);
    expect(g2!.feedsInto.map((n) => `${n.file}:${n.hop}`)).toEqual([
      "src/db.ts:1",
      "src/util.ts:2",
    ]);

    expect(buildFileGraph("src/missing.ts", graph, 1)).toBeUndefined();
  });
});

describe("rankHubs", () => {
  it("ranks connected units by degree with deterministic tie-breaking", () => {
    const units: Unit[] = [
      makeUnit({ id: "a", name: "isolated", path: "a.ts", startLine: 1, calls: [] }),
      makeUnit({ id: "b", name: "leaf", path: "b.ts", startLine: 1, calls: [] }),
      makeUnit({ id: "c", name: "hub", path: "c.ts", startLine: 1, calls: ["leaf"] }),
      makeUnit({ id: "d", name: "caller1", path: "d.ts", startLine: 1, calls: ["hub"] }),
      makeUnit({ id: "e", name: "caller2", path: "e.ts", startLine: 1, calls: ["hub"] }),
    ];
    const graph = buildGraph(units);

    const hubs = rankHubs(graph, 3);
    expect(hubs.map((h) => `${h.unit.name}:${h.score}`)).toEqual([
      "hub:3",
      "leaf:1",
      "caller1:1",
    ]);
    expect(hubs.some((h) => h.unit.name === "isolated")).toBe(false);
  });
});

describe("parseCard effects", () => {
  const base = {
    summary: "s",
    purpose: "p",
    problemSolved: "ps",
    sideEffects: [],
    relations: [],
    criticalityReason: "c",
    gotchas: [],
    confidence: 0.9,
  };

  it("accepts optional effects string[], null/omitted, and rejects bad effects", () => {
    const withEffects = parseCard(JSON.stringify({ ...base, effects: ["Reads FS", "Pure"] }));
    expect(withEffects.ok).toBe(true);
    if (withEffects.ok) expect(withEffects.card.effects).toEqual(["Reads FS", "Pure"]);

    const withNull = parseCard(JSON.stringify({ ...base, effects: null }));
    expect(withNull.ok).toBe(true);
    if (withNull.ok) expect(withNull.card.effects).toBeUndefined();

    const badEffects = parseCard(JSON.stringify({ ...base, effects: [123] }));
    expect(badEffects.ok).toBe(false);
  });
});
