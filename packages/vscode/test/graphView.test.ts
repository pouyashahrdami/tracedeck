import { describe, expect, it } from "vitest";
import { buildGraph, type Unit } from "../../engine/src/index.js";
import { GRAPH_ROWS, rankNeighbours, renderGraphPanel } from "../src/graphView.js";

const unit = (name: string, calls: string[] = [], path = "src/a.ts"): Unit => ({
  id: `${path}#${name}`, name, qualifiedName: name, kind: "function", path,
  startLine: 1, endLine: 5, bodyHash: "h", exported: true, calls, body: `function ${name}() {}`,
});

describe("graph panel", () => {
  it("draws each neighbour once, even if a unit is listed twice", () => {
    const a = unit("a", ["hub"]);
    const graph = buildGraph([a, unit("hub")]);
    expect(rankNeighbours([a, a, a], graph)).toHaveLength(1);
  });

  it("caps each side and offers the rest behind a toggle", () => {
    const callers = Array.from({ length: GRAPH_ROWS + 4 }, (_, i) => unit(`caller${i}`, ["hub"]));
    const hub = unit("hub");
    const graph = buildGraph([hub, ...callers]);
    const state = { graph, unit: hub, getCard: () => undefined, expanded: { callers: false, callees: false } };
    const closed = renderGraphPanel(state);
    expect(closed).toContain("+ 4 more");
    expect(closed.match(/data-act="select"/g)).toHaveLength(GRAPH_ROWS);
    const open = renderGraphPanel({ ...state, expanded: { callers: true, callees: false } });
    expect(open).toContain("Show fewer");
    expect(open.match(/data-act="select"/g)).toHaveLength(GRAPH_ROWS + 4);
  });

  it("shows an empty state without a unit and escapes names", () => {
    const graph = buildGraph([]);
    expect(renderGraphPanel({ graph, unit: undefined, getCard: () => undefined, expanded: { callers: false, callees: false } })).toContain("Put the cursor inside a function");
    const evil = unit("<img onerror=x>");
    expect(renderGraphPanel({ graph: buildGraph([evil]), unit: evil, getCard: () => undefined, expanded: { callers: false, callees: false } })).not.toContain("<img onerror");
  });
});
