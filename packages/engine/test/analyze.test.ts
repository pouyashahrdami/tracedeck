import { describe, it, expect } from "vitest";
import {
  buildGraph,
  checkBoundaries,
  findCycles,
  findDeadCode,
  findSinkPaths,
  impactedTests,
  indexFile,
  sqlLineage,
  type Unit,
} from "../src/index.js";

async function project(files: Record<string, string>): Promise<Unit[]> {
  const all: Unit[] = [];
  for (const [path, source] of Object.entries(files)) {
    all.push(...(await indexFile({ path, source, lang: "typescript" })));
  }
  return all;
}

describe("Test Impact Analysis, Dead Code, Cycles & Boundaries", () => {
  it("impactedTests finds exact test files reaching changed functions", async () => {
    const units = await project({
      "src/math.ts": "export function add(a: number, b: number) { return a + b; }\nexport function sub(a: number, b: number) { return a - b; }",
      "src/service.ts": "import { add } from './math.js';\nexport function calc() { return add(1, 2); }",
      "test/calc.test.ts": "import { calc } from '../src/service.js';\nfunction testCalc() { return calc(); }",
      "test/sub.test.ts": "import { sub } from '../src/math.js';\nfunction testSub() { return sub(2, 1); }",
    });
    const graph = buildGraph(units);
    const changes = new Map<string, [number, number][]>([["src/math.ts", [[0, 0]]]]);
    const res = impactedTests(units, graph, changes);
    expect(res.testFiles).toEqual(["test/calc.test.ts"]);
    expect(res.byUnit.get("src/math.ts#add")).toEqual(["test/calc.test.ts"]);
  });

  it("findDeadCode identifies unreferenced internal functions and unused exports", async () => {
    const units = await project({
      "src/a.ts": `function unusedHelper() { return 1; }
function usedHelper() { return 2; }
export function usedApi() { return usedHelper(); }
export function unusedApi() { return 3; }`,
      "src/entry.ts": "import { usedApi } from './a.js';\nexport function main() { return usedApi(); }",
    });
    const graph = buildGraph(units);
    const dead = findDeadCode(graph);
    expect(dead.unreferencedInternal.map((u) => u.id)).toEqual(["src/a.ts#unusedHelper"]);
    expect(dead.unusedExports.map((u) => u.id)).toEqual(["src/a.ts#unusedApi"]);
  });

  it("findCycles detects both unit-level and file-level dependency cycles", async () => {
    const units = await project({
      "src/a.ts": "import { bFn } from './b.js';\nexport function aFn() { return bFn(); }",
      "src/b.ts": "import { aFn } from './a.js';\nexport function bFn() { return aFn(); }",
      "src/c.ts": "export function cFn() { return 1; }",
    });
    const graph = buildGraph(units);
    const cycles = findCycles(graph);
    expect(cycles.unitCycles.length).toBe(1);
    expect(cycles.unitCycles[0]!.sort()).toEqual(["src/a.ts#aFn", "src/b.ts#bFn"]);
    expect(cycles.fileCycles.length).toBe(1);
    expect(cycles.fileCycles[0]!.sort()).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("checkBoundaries reports cross-layer call violations", async () => {
    const units = await project({
      "src/ui/page.ts": "import { queryUsers } from '../db/users.js';\nexport function render() { return queryUsers(); }",
      "src/db/users.ts": "export function queryUsers() { return []; }",
    });
    const graph = buildGraph(units);
    const violations = checkBoundaries(graph, [
      { from: "src/ui", forbid: "src/db", reason: "UI must not call DB directly" },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.caller.id).toBe("src/ui/page.ts#render");
    expect(violations[0]!.callee.id).toBe("src/db/users.ts#queryUsers");
  });

  it("findSinkPaths traces paths from entry points to sensitive sinks", async () => {
    const units = await project({
      "src/routes.ts": `import { runCmd } from './exec.js';
export function handleWebhook(payload: string) { return runCmd(payload); }`,
      "src/exec.ts": `import { execSync } from 'node:child_process';
export function runCmd(cmd: string) { return execSync(cmd); }`,
    });
    const graph = buildGraph(units);
    const paths = findSinkPaths(graph, { tags: ["exec"] });
    expect(paths.length).toBeGreaterThanOrEqual(1);
    const hit = paths.find((p) => p.entryPoint.unit.id === "src/routes.ts#handleWebhook");
    expect(hit).toBeDefined();
    expect(hit!.sink.id).toBe("src/exec.ts#runCmd");
    expect(hit!.tags).toContain("exec");
    expect(hit!.path.map((u) => u.name)).toEqual(["handleWebhook", "runCmd"]);
  });

  it("sqlLineage links SQL tables to app readers and writers", async () => {
    const sqlUnits = await indexFile({
      path: "db/schema.sql",
      source: "CREATE TABLE invoices (id INT PRIMARY KEY, total INT);",
      lang: "sql",
    });
    const appUnits = await project({
      "src/billing.ts": `export function listInvoices() { return db.query("SELECT id, total FROM invoices"); }
export function createInvoice(total: number) { return db.query("INSERT INTO invoices (total) VALUES ($1)"); }`,
    });
    const graph = buildGraph([...sqlUnits, ...appUnits]);
    const lineage = sqlLineage(graph);
    const inv = lineage.find((l) => l.sqlUnit.name === "invoices");
    expect(inv).toBeDefined();
    expect(inv!.readers.map((u) => u.name)).toEqual(["listInvoices"]);
    expect(inv!.writers.map((u) => u.name)).toEqual(["createInvoice"]);
  });
});

describe("findCycles on deep graphs", () => {
  it("does not overflow the stack on a 50k-long call chain and finds the cycle closing it", () => {
    const n = 50_000;
    const units = Array.from({ length: n }, (_, i) => ({ id: `f${i}.ts#f${i}`, name: `f${i}`, qualifiedName: `f${i}`, kind: "function", path: `f${i}.ts`, startLine: 0, endLine: 1, bodyHash: "", exported: false, calls: [`f${(i + 1) % n}`], body: "" }) as Unit);
    const r = findCycles(buildGraph(units));
    expect(r.unitCycles).toHaveLength(1);
    expect(r.unitCycles[0]).toHaveLength(n);
  });
});
