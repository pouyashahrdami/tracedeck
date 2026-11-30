import { describe, expect, it } from "vitest";
import { buildGraph, type CardHit, type Unit } from "../../engine/src/index.js";
import { renderHtml, type ViewState } from "../src/inspectorView.js";

const unit = (name: string, calls: string[] = [], path = "src/a.ts"): Unit => ({
  id: `${path}#${name}`, name, qualifiedName: name, kind: "function", path,
  startLine: 1, endLine: 5, bodyHash: "h", exported: true, calls, body: `function ${name}() {}`,
});
const units = [unit("main", ["work"]), unit("work", ["leaf"], "src/b.ts"), unit("leaf", [], "src/c.ts")];
const graph = buildGraph(units);
const hit: CardHit = {
  status: "stale",
  card: {
    summary: "Does the work.", purpose: "p", problemSolved: "q", sideEffects: ["writes a file"], relations: [],
    criticalityReason: "r", gotchas: ["Order matters."], confidence: 0.8, effects: ["fs"],
    inputs: [{ name: "id", source: "caller", note: "the id" }], outputs: { type: "void", description: "nothing" },
  },
} as CardHit;

const state = (over: Partial<ViewState> = {}): ViewState => ({
  canBack: false, canForward: false, flowDirection: "downstream",
  aiLabel: "Claude Code", getCard: () => undefined, ...over,
});

describe("editor Inspector", () => {
  it("shows the risk sentence and card sections, with Re-ask for a stale card", () => {
    const html = renderHtml(units[1]!, graph, hit, state());
    expect(html).toContain("A change reaches");
    expect(html).toContain("Order matters.");
    expect(html).toContain("Inputs");
    expect(html).toContain("Re-ask AI");
  });
  it("has no call graph or Unit/File tabs; the call graph lives in the bottom Panel", () => {
    const html = renderHtml(units[1]!, graph, hit, state());
    expect(html).not.toContain("Call graph around");
    expect(html).not.toContain('data-mode=');
    expect(html).not.toContain("Files that call into this one");
    expect(html).toContain("Downstream");
  });
  it("offers Ask AI when unexplained and escapes names", () => {
    expect(renderHtml(units[1]!, graph, undefined, state())).toContain("Ask AI");
    const evil = unit("<img onerror=x>");
    expect(renderHtml(evil, buildGraph([evil]), undefined, state())).not.toContain("<img onerror");
  });
  it("warns when a card claims a caller the index does not back up", () => {
    const bad = { ...hit, card: { ...hit.card, relations: [{ unit: "src/c.ts#leaf", role: "calledBy", note: "" }] } } as CardHit;
    const html = renderHtml(units[1]!, graph, bad, state());
    expect(html).toContain("Not backed by the call graph");
    expect(html).toContain("called by leaf");
  });
  it("lists what a change reaches, as clickable names", () => {
    const html = renderHtml(units[2]!, graph, undefined, state());
    expect(html).toContain("Reaches");
    expect(html).toContain('data-unit-id="src/a.ts#main"');
  });
});
