import { describe, expect, it } from "vitest";
import { buildFollowUpPrompt, buildGraph, buildSubgraph, indexFile, packContext, parseCard, type Unit } from "../src/index.js";

describe("indexFile signature extraction", () => {
  it("extracts params and returnType for TypeScript, JavaScript, and Python functions", async () => {
    const tsUnits = await indexFile({
      path: "src/calc.ts",
      lang: "typescript",
      source: `export function add(a: number, b: number): number { return a + b; }
const mul = (x: number, y = 2): number => x * y;`,
    });
    expect(tsUnits[0]?.params).toEqual(["a: number", "b: number"]);
    expect(tsUnits[0]?.returnType).toBe("number");
    expect(tsUnits[1]?.params).toEqual(["x: number", "y = 2"]);
    expect(tsUnits[1]?.returnType).toBe("number");

    const jsUnits = await indexFile({
      path: "src/util.js",
      lang: "javascript",
      source: `function greet(name) { return "hi " + name; }`,
    });
    expect(jsUnits[0]?.params).toEqual(["name"]);
    expect(jsUnits[0]?.returnType).toBeUndefined();

    const pyUnits = await indexFile({
      path: "app.py",
      lang: "python",
      source: `def score(items: list[str], weight: float = 1.0) -> float:\n    return weight\n`,
    });
    expect(pyUnits[0]?.params).toEqual(["items: list[str]", "weight: float = 1.0"]);
    expect(pyUnits[0]?.returnType).toBe("float");
  });
});

function makeUnit(name: string, calls: string[] = []): Unit {
  return {
    id: `src/a.ts#${name}`,
    name,
    qualifiedName: name,
    kind: "function",
    path: "src/a.ts",
    startLine: 0,
    endLine: 1,
    bodyHash: name,
    exported: true,
    calls,
    body: `function ${name}() {}`,
  };
}

describe("buildSubgraph", () => {
  it("returns 1-hop and 2-hop callers, callees, and deduplicated edges", () => {
    const rootCaller = makeUnit("entry", ["controller"]);
    const controller = makeUnit("controller", ["service"]);
    const service = makeUnit("service", ["repo"]);
    const repo = makeUnit("repo", ["db"]);
    const db = makeUnit("db", []);
    const graph = buildGraph([rootCaller, controller, service, repo, db]);

    const hop1 = buildSubgraph(service.id, graph, 1)!;
    expect(hop1.center.id).toBe(service.id);
    expect(hop1.callers).toEqual([{ unit: controller, hop: 1 }]);
    expect(hop1.callees).toEqual([{ unit: repo, hop: 1 }]);
    expect(hop1.edges).toEqual([
      { from: controller.id, to: service.id },
      { from: service.id, to: repo.id },
    ]);

    const hop2 = buildSubgraph(service.id, graph, 2)!;
    expect(hop2.callers.map((c) => [c.unit.name, c.hop])).toEqual([
      ["controller", 1],
      ["entry", 2],
    ]);
    expect(hop2.callees.map((c) => [c.unit.name, c.hop])).toEqual([
      ["repo", 1],
      ["db", 2],
    ]);
    expect(hop2.edges).toEqual([
      { from: controller.id, to: service.id },
      { from: rootCaller.id, to: controller.id },
      { from: service.id, to: repo.id },
      { from: repo.id, to: db.id },
    ]);
  });
});

describe("card inputs/outputs & follow-up prompt", () => {
  it("accepts optional inputs and outputs in parseCard while staying backwards-compatible", () => {
    const base = {
      summary: "Charges card",
      purpose: "Processes payment",
      problemSolved: "Handles billing",
      sideEffects: ["writes charge row"],
      relations: [],
      criticalityReason: "Money path",
      gotchas: ["Retries must be idempotent"],
      confidence: 0.9,
    };

    const legacy = parseCard(JSON.stringify(base));
    expect(legacy.ok).toBe(true);

    const nulled = parseCard(JSON.stringify({ ...base, inputs: null, outputs: null }));
    expect(nulled.ok).toBe(true);

    const rich = parseCard(
      JSON.stringify({
        ...base,
        inputs: [{ name: "orderId", source: "checkoutHandler", note: "validated order id" }],
        outputs: { type: "Receipt", description: "Created payment receipt" },
      }),
    );
    expect(rich.ok).toBe(true);
    if (rich.ok) {
      expect(rich.card.inputs).toEqual([{ name: "orderId", source: "checkoutHandler", note: "validated order id" }]);
      expect(rich.card.outputs).toEqual({ type: "Receipt", description: "Created payment receipt" });
    }

    const bad = parseCard(JSON.stringify({ ...base, inputs: [{ name: 123 }] }));
    expect(bad.ok).toBe(false);
  });

  it("builds a contextual follow-up prompt with unit, card, and question", () => {
    const fn = makeUnit("charge", ["saveReceipt"]);
    const graph = buildGraph([fn, makeUnit("saveReceipt")]);
    const pack = packContext(fn, graph, { maxChars: 4000 });
    const prompt = buildFollowUpPrompt(fn, pack, "What happens if saveReceipt throws?", {
      summary: "Charges card",
      purpose: "Processes payment",
      problemSolved: "Handles billing",
      sideEffects: [],
      relations: [],
      criticalityReason: "Core billing",
      gotchas: [],
      confidence: 0.9,
    });
    expect(prompt.user).toContain("src/a.ts#charge");
    expect(prompt.user).toContain("Charges card");
    expect(prompt.user).toContain("What happens if saveReceipt throws?");
  });
});
