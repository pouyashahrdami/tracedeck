import { describe, expect, it } from "vitest";
import { buildGraph, type CardHit, type Unit } from "../../engine/src/index.js";
import { renderDock, type DockState } from "../src/dockView.js";

const unit = (name: string, calls: string[] = []): Unit => ({
  id: `src/a.ts#${name}`, name, qualifiedName: name, kind: "function", path: "src/a.ts",
  startLine: 1, endLine: 5, bodyHash: "h", exported: true, calls, body: `function ${name}() {}`,
});

function state(over: Partial<DockState> = {}): DockState {
  const units = [unit("main", ["work"]), unit("work", ["leaf"]), unit("leaf")];
  const graph = buildGraph(units);
  return {
    graph, unit: units[1], hit: undefined, tab: "brief", flowDirection: "downstream",
    canBack: false, canForward: false, aiLabel: "Claude Code", getCard: () => undefined, ...over,
  };
}

describe("renderDock", () => {
  it("brief names the risk and offers Ask AI for an unexplained unit", () => {
    const html = renderDock(state());
    expect(html).toContain("A change reaches");
    expect(html).toContain("Ask AI");
    expect(html).toContain("Ask Claude Code about work");
  });
  it("flow lists steps and flags the missing explanations", () => {
    const html = renderDock(state({ tab: "flow" }));
    expect(html).toContain("have no current explanation");
  });
  it("shows an empty state without a unit and escapes names", () => {
    expect(renderDock(state({ unit: undefined }))).toContain("Put the cursor inside a function");
    const evil = unit("<img onerror=x>");
    const html = renderDock(state({ unit: evil, graph: buildGraph([evil]) }));
    expect(html).not.toContain("<img onerror");
  });
  it("warns when a card claims a call the index does not back up", () => {
    const card = { summary: "Does it.", purpose: "", problemSolved: "", sideEffects: [], criticalityReason: "", gotchas: [], confidence: 1,
      relations: [{ unit: "src/a.ts#main", role: "calls", note: "" }, { unit: "src/a.ts#leaf", role: "calls", note: "" }] };
    const html = renderDock(state({ hit: { status: "fresh", card } as CardHit }));
    expect(html).toContain("Not backed by the call graph");
    expect(html).toContain("calls main");
    expect(html).not.toContain("calls leaf");
  });
});
