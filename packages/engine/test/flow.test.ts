import { describe, it, expect } from "vitest";
import { buildGraph, detectEntryPoints, indexFile, traceFlow } from "../src/index.js";

const SAMPLE = `
export function activate() {
  initDb();
  handleRequest();
}

function handleRequest() {
  validateToken();
  saveOrder();
}

function initDb() {}
function validateToken() {}
function saveOrder() {
  handleRequest();
}
`;

describe("flow", () => {
  it("detects entry points prioritizing activate/main and exported roots", async () => {
    const units = await indexFile({ path: "src/app.ts", source: SAMPLE, lang: "typescript" });
    const graph = buildGraph(units);
    const entries = detectEntryPoints(graph, units);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries[0]!.unit.name).toBe("activate");
  });

  it("traces downstream flow with cycle protection and upstream callers", async () => {
    const units = await indexFile({ path: "src/app.ts", source: SAMPLE, lang: "typescript" });
    const graph = buildGraph(units);
    const downstream = traceFlow(graph, "src/app.ts#activate");
    expect(downstream.steps.map((s) => `${s.depth}:${s.unit.name}${s.cycle ? "*" : ""}`)).toEqual([
      "0:activate",
      "1:initDb",
      "1:handleRequest",
      "2:validateToken",
      "2:saveOrder",
      "3:handleRequest*",
    ]);

    const upstream = traceFlow(graph, "src/app.ts#validateToken", { direction: "upstream" });
    expect(upstream.steps.map((s) => `${s.depth}:${s.unit.name}${s.cycle ? "*" : ""}`)).toEqual([
      "0:validateToken",
      "1:handleRequest",
      "2:activate",
      "2:saveOrder",
      "3:handleRequest*",
    ]);
  });
});
