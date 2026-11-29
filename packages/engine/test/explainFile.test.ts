import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { indexFile, explainFile, createCardStore, type LLMProvider, type Unit } from "../src/index.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "atlas-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fake() {
  const prompts: string[] = [];
  const provider: LLMProvider = {
    id: "fake",
    async complete({ user }) {
      prompts.push(user);
      const id = /Explain unit (\S+)\.$/.exec(user)![1]!;
      return JSON.stringify({
        summary: `Summary of ${id}`, purpose: "p", problemSolved: "q", sideEffects: [],
        relations: [], criticalityReason: "r", gotchas: [], confidence: 0.9,
      });
    },
  };
  const order = () => prompts.map((p) => /Explain unit (\S+)\.$/.exec(p)![1]!);
  return { provider, prompts, order };
}

const chain = (extra = "") =>
  `export function a() { return b(); }\nfunction b() { return c(); }\nfunction c() { return ${extra || "1"}; }`;

async function units(source: string): Promise<Unit[]> {
  return indexFile({ path: "x.ts", source, lang: "typescript" });
}

describe("explainFile", () => {
  it("explains callees before callers and feeds their summaries upward", async () => {
    const us = await units(chain());
    const f = fake();
    await explainFile({ file: "x.ts", units: us, provider: f.provider, store: createCardStore(dir) });
    expect(f.order()).toEqual(["x.ts#c", "x.ts#b", "x.ts#a"]);
    const promptForB = f.prompts[1]!;
    expect(promptForB).toContain("Summary of x.ts#c");
    expect(promptForB).not.toContain("return 1;");
  });

  it("returns a card for every unit in the file and stores them", async () => {
    const us = await units(chain());
    const store = createCardStore(dir);
    const results = await explainFile({ file: "x.ts", units: us, provider: fake().provider, store });
    expect(results.map((r) => r.unit.id).sort()).toEqual(["x.ts#a", "x.ts#b", "x.ts#c"]);
    expect(store.get(us.find((u) => u.name === "a")!)!.status).toBe("fresh");
  });

  it("skips fresh cards and regenerates only stale ones", async () => {
    const store = createCardStore(dir);
    await explainFile({ file: "x.ts", units: await units(chain()), provider: fake().provider, store });

    const f = fake();
    const results = await explainFile({ file: "x.ts", units: await units(chain("2")), provider: f.provider, store });
    expect(f.order()).toEqual(["x.ts#c"]);
    expect(results.filter((r) => r.cached).map((r) => r.unit.id).sort()).toEqual(["x.ts#a", "x.ts#b"]);
  });

  it("terminates on mutually recursive functions", async () => {
    const us = await units("function p() { return q(); }\nfunction q() { return p(); }");
    const f = fake();
    await explainFile({ file: "x.ts", units: us, provider: f.provider, store: createCardStore(dir) });
    expect(f.order().sort()).toEqual(["x.ts#p", "x.ts#q"]);
  });

  it("only explains units from the requested file", async () => {
    const other = await indexFile({ path: "y.ts", source: "export function z() { return 1; }", lang: "typescript" });
    const f = fake();
    await explainFile({ file: "x.ts", units: [...(await units(chain())), ...other], provider: f.provider, store: createCardStore(dir) });
    expect(f.order()).not.toContain("y.ts#z");
  });
});
