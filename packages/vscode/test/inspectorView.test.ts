import { describe, expect, it } from "vitest";
import { buildFileGraph, buildGraph, type CardHit, type Unit } from "../../engine/src/index.js";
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
  canBack: false, canForward: false, graphMode: "unit", flowDirection: "downstream",
  aiLabel: "Claude Code", expanded: { callers: false, callees: false }, getCard: () => undefined, ...over,
});

describe("editor Inspector", () => {
  it("shows the risk sentence, graph and card sections, with Re-ask for a stale card", () => {
    const html = renderHtml(units[1]!, undefined, graph, hit, state());
    expect(html).toContain("A change reaches");
    expect(html).toContain('data-act="select"');
    expect(html).toContain("Order matters.");
    expect(html).toContain("Inputs");
    expect(html).toContain("Re-ask AI");
  });
  it("renders file and flow modes", () => {
    const file = renderHtml(units[1]!, buildFileGraph("src/b.ts", graph, 1), graph, undefined, state({ graphMode: "file" }));
    expect(file).toContain("Files that call into this one");
    expect(file).toContain('data-act="selectFile"');
    const flow = renderHtml(units[1]!, undefined, graph, undefined, state({ graphMode: "flow" }));
    expect(flow).toContain("Downstream");
  });
  it("offers Ask AI when unexplained and escapes names", () => {
    expect(renderHtml(units[1]!, undefined, graph, undefined, state())).toContain("Ask AI");
    const evil = unit("<img onerror=x>");
    expect(renderHtml(evil, undefined, buildGraph([evil]), undefined, state())).not.toContain("<img onerror");
  });
});
