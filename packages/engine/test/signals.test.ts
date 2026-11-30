import { describe, it, expect } from "vitest";
import { indexFile, buildGraph, computeSignals, type Unit } from "../src/index.js";

async function project(files: Record<string, string>): Promise<Unit[]> {
  const all: Unit[] = [];
  for (const [path, source] of Object.entries(files)) {
    all.push(...(await indexFile({ path, source, lang: path.endsWith(".py") ? "python" : "typescript" })));
  }
  return all;
}

describe("computeSignals", () => {
  it("counts callers and distinct caller files across the project", async () => {
    const units = await project({
      "a.ts": "export function pay() { return 1; }",
      "b.ts": "export function checkout() { return pay(); }",
      "c.ts": "export function refund() { return pay(); }\nexport function again() { return pay(); }",
    });
    const g = buildGraph(units);
    const pay = units.find((u) => u.name === "pay")!;
    const s = computeSignals(pay, g);
    expect(s.callerCount).toBe(3);
    expect(s.callerFiles).toBe(2);
    expect(s.calleeCount).toBe(0);
    expect(s.exported).toBe(true);
  });

  it("does not count a unit calling itself or unrelated names as callers", async () => {
    const units = await project({
      "a.ts": "export function walk(n) { return walk(n - 1); }\nfunction other() { return unrelated(); }",
    });
    const g = buildGraph(units);
    expect(computeSignals(units.find((u) => u.name === "walk")!, g).callerCount).toBe(0);
  });

  it("flags sensitive side effects from the body", async () => {
    const units = await project({
      "a.ts": `import fs from "fs";
export async function save(user) {
  await db.query("INSERT INTO users VALUES (1)");
  const r = await fetch("https://api.example.com");
  fs.writeFileSync("x", "y");
  return stripe.charges.create({ amount: 1 });
}`,
      "b.ts": "export function add(a, b) { return a + b; }",
    });
    const g = buildGraph(units);
    const save = computeSignals(units.find((u) => u.name === "save")!, g);
    expect(save.sensitive.sort()).toEqual(["database", "filesystem", "network", "payment"]);
    expect(computeSignals(units.find((u) => u.name === "add")!, g).sensitive).toEqual([]);
  });

  it("measures size and branching complexity", async () => {
    const units = await project({
      "a.ts": `export function f(x) {
  if (x > 1) { return 1; }
  for (const i of x) { if (i && x) { return 2; } }
  return x ? 3 : 4;
}`,
    });
    const s = computeSignals(units[0]!, buildGraph(units));
    expect(s.lineCount).toBe(5);
    expect(s.complexity).toBe(6);
  });

  it("ignores sensitive keywords and branch tokens inside comments, and branch tokens in strings", async () => {
    const units = await project({
      "a.ts": `export function describe(name: string) {
  // if (a && b) { db.query("SELECT * FROM users"); stripe.charges.create(); }
  /* password token fetch execSync */
  const label = "if you want to retry? check this || that";
  return label + name;
}`,
    });
    const s = computeSignals(units[0]!, buildGraph(units));
    expect(s.sensitive).toEqual([]);
    expect(s.complexity).toBe(1);
  });
});
