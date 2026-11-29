import { describe, expect, it } from "vitest";
import {
  buildSmartFollowUpChips,
  computeFlowTreeMeta,
  formatUnitMarkdown,
  linkifySymbols,
} from "../src/inspectorCore.js";
import type { Unit } from "../../engine/src/index.js";

function makeUnit(id: string, name: string, path = "src/a.ts"): Unit {
  return {
    id,
    name,
    qualifiedName: name,
    kind: "function",
    path,
    startLine: 1,
    endLine: 5,
    bodyHash: "h",
    exported: true,
    calls: [],
    body: `function ${name}() {}`,
  };
}

describe("linkifySymbols", () => {
  it("escapes HTML and turns known symbol names into clickable links without corrupting tags", () => {
    const units = [
      makeUnit("a#buildGraph", "buildGraph", "src/graph.ts"),
      makeUnit("a#parseCard", "parseCard", "src/synthesize.ts"),
      makeUnit("a#fn", "fn", "src/a.ts"), // too short (< 3 chars), ignored
    ];

    const out = linkifySymbols(
      "Calls buildGraph & <script>parseCard</script>; skips fn and buildGraphHelper.",
      units,
      "a#other",
    );

    expect(out).toContain('<button type="button" class="sym-link" data-unit-id="a#buildGraph">buildGraph</button>');
    expect(out).toContain('&amp; &lt;script&gt;<button type="button" class="sym-link" data-unit-id="a#parseCard">parseCard</button>&lt;/script&gt;');
    expect(out).toContain("skips fn and buildGraphHelper.");
  });

  it("computes flow tree parent indices and hasChildren flags", () => {
    const meta = computeFlowTreeMeta([{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 1 }]);
    expect(meta).toEqual([
      { hasChildren: true, parentIndex: null },
      { hasChildren: true, parentIndex: 0 },
      { hasChildren: false, parentIndex: 1 },
      { hasChildren: false, parentIndex: 0 },
    ]);
  });

  it("builds context-aware follow-up chips and formats unit markdown", () => {
    const sqlUnit = makeUnit("sql#q", "get_orders", "db/orders.sql");
    const sqlChips = buildSmartFollowUpChips(sqlUnit, undefined, "MEDIUM");
    expect(sqlChips[0]!.label).toBe("Tables & joins");

    const tsUnit = { ...makeUnit("a#save", "saveOrder", "src/orders.ts"), params: ["order"], returnType: "Promise<void>" };
    const md = formatUnitMarkdown(tsUnit, undefined, [makeUnit("a#api", "postOrder")], []);
    expect(md).toContain("`saveOrder(order): Promise<void>`");
    expect(md).toContain("**Callers (1):** `postOrder`");
  });
});
