import { describe, it, expect } from "vitest";
import { indexFile, buildGraph, packContext, type Unit } from "../src/index.js";

async function project(files: Record<string, string>): Promise<Unit[]> {
  const all: Unit[] = [];
  for (const [path, source] of Object.entries(files)) all.push(...(await indexFile({ path, source, lang: "typescript" })));
  return all;
}

const FILES = {
  "pay.ts": "export function pay(order) {\n  const ok = validate(order);\n  return charge(order, ok);\n}",
  "validate.ts": "export function validate(o) { return !!o; }",
  "charge.ts": "export function charge(o, ok) { return ok ? 1 : 0; }",
  "shop.ts": "export function checkout(o) { return pay(o); }",
};

describe("packContext", () => {
  it("includes the unit body, its callees and its callers with their ids", async () => {
    const units = await project(FILES);
    const g = buildGraph(units);
    const pay = units.find((u) => u.name === "pay")!;
    const pack = packContext(pay, g, { maxChars: 10_000 });
    expect(pack.text).toContain("const ok = validate(order);");
    expect(pack.callees.sort()).toEqual(["charge.ts#charge", "validate.ts#validate"]);
    expect(pack.callers).toEqual(["shop.ts#checkout"]);
    expect(pack.text).toContain("shop.ts#checkout");
    expect(pack.truncated).toBe(false);
  });

  it("uses a callee's known summary instead of its raw code", async () => {
    const units = await project(FILES);
    const g = buildGraph(units);
    const pay = units.find((u) => u.name === "pay")!;
    const pack = packContext(pay, g, {
      maxChars: 10_000,
      summaries: new Map([["validate.ts#validate", "Checks an order is non-empty"]]),
    });
    expect(pack.text).toContain("Checks an order is non-empty");
    expect(pack.text).not.toContain("return !!o;");
    expect(pack.text).toContain("return ok ? 1 : 0;"); // charge has no summary yet
  });

  it("respects the budget by dropping callers first and keeps the unit body", async () => {
    const units = await project(FILES);
    const g = buildGraph(units);
    const pay = units.find((u) => u.name === "pay")!;
    const full = packContext(pay, g, { maxChars: 10_000 });
    const tight = packContext(pay, g, { maxChars: full.text.length - 10 });
    expect(tight.text.length).toBeLessThanOrEqual(full.text.length - 10);
    expect(tight.truncated).toBe(true);
    expect(tight.callers).toEqual([]);
    expect(tight.text).toContain("const ok = validate(order);");
  });
});
