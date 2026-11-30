import { describe, expect, it } from "vitest";
import { buildGraph, type CardHit, type Unit } from "../../engine/src/index.js";
import { sameHtml } from "../src/inspectorCore.js";
import { renderDock, type DockState } from "../src/dockView.js";

const unit = (name: string, calls: string[] = []): Unit => ({
  id: `src/a.ts#${name}`, name, qualifiedName: name, kind: "function", path: "src/a.ts",
  startLine: 1, endLine: 5, bodyHash: "h", exported: true, calls, body: `function ${name}() {}`,
});

const sensitiveUnit = (name: string, body: string, calls: string[] = []): Unit => ({ ...unit(name, calls), body });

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
  it("re-renders of the same state are identical apart from the nonce, so the view is not reloaded", () => {
    const a = renderDock(state());
    const b = renderDock(state());
    expect(a).not.toBe(b);
    expect(sameHtml(a, b)).toBe(true);
    expect(sameHtml(a, renderDock(state({ tab: "flow" })))).toBe(false);
  });
  it("keeps scroll and open sections across reloads and has no fixed widths", () => {
    const html = renderDock(state());
    expect(html).toContain("data-keep");
    expect(html).toContain("vs.setState");
    expect(html).not.toMatch(/[^-]width:\d{3,}px|vw|vh/);
  });

  it("lists the entry points and sensitive code a change reaches, as clickable names", () => {
    const units = [
      unit("handler", ["save"]), // entry point: nothing calls it
      sensitiveUnit("save", "function save() { fetch('/x') }", ["write"]),
      sensitiveUnit("write", "function write() { db.query('x') }"),
    ];
    const html = renderDock(state({ graph: buildGraph(units), unit: units[2] }));
    expect(html).toContain("Reaches");
    expect(html).toContain('data-id="src/a.ts#handler"'); // entry point, clickable
    expect(html).toContain("network");
    expect(html).toContain('data-id="src/a.ts#save"'); // sensitive caller, clickable
  });
  it("shows no Reaches section for a function nobody calls", () => {
    const u = [unit("lonely")];
    expect(renderDock(state({ graph: buildGraph(u), unit: u[0] }))).not.toContain("Reaches");
  });

  it("renders a Pin toggle, complexity/perf flags, and direct Callers/Callees in Brief", () => {
    const slow = sensitiveUnit(
      "loadAll",
      "async function loadAll(ids: string[]) {\n  for (const id of ids) {\n    await fetch('/x/' + id);\n  }\n}",
      ["helper"],
    );
    const caller = unit("handler", ["loadAll"]);
    const helper = unit("helper");
    const html = renderDock(state({ graph: buildGraph([caller, slow, helper]), unit: slow, pinned: true }));
    expect(html).toContain('data-act="pin"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("O(n)");
    expect(html).toContain("n-plus-one");
    expect(html).toContain("Callers (1)");
    expect(html).toContain("Callees (1)");
    expect(html).toContain('data-id="src/a.ts#handler"');
    expect(html).toContain('data-id="src/a.ts#helper"');
  });
});
