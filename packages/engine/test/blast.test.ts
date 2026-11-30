import { describe, it, expect } from "vitest";
import { buildGraph, blastRadius, formatBlastMarkdown, indexFile } from "../src/index.js";

const SRC = `export function main() { handle(); }
function handle() { save(); }
function save() { fetch("/x"); loop(); }
function loop() { save(); }
function alone() {}
`;

async function graphOf(source: string) {
  const units = await indexFile({ path: "a.ts", source, lang: "typescript" });
  return buildGraph(units);
}

describe("blastRadius", () => {
  it("walks callers transitively, nearest first, and survives cycles", async () => {
    const g = await graphOf(SRC);
    const r = blastRadius("a.ts#save", g)!;
    expect(r.affected.map((n) => [n.unit.name, n.depth])).toEqual([["handle", 1], ["loop", 1], ["main", 2]]);
  });

  it("reports entry points reached and sensitive tags on the path", async () => {
    const r = blastRadius("a.ts#save", await graphOf(SRC))!;
    expect(r.entryPoints.map((n) => n.unit.name)).toEqual(["main"]);
    expect(r.sensitive.network?.map((u) => u.name)).toEqual(["save"]);
  });

  it("handles a unit nobody calls and an unknown id", async () => {
    const g = await graphOf(SRC);
    expect(blastRadius("a.ts#alone", g)!.affected).toEqual([]);
    expect(formatBlastMarkdown(blastRadius("a.ts#alone", g)!)).toContain("Nothing in the indexed code calls this");
    expect(blastRadius("nope", g)).toBeUndefined();
  });

  it("formats a readable markdown report", async () => {
    const md = formatBlastMarkdown(blastRadius("a.ts#save", await graphOf(SRC))!);
    expect(md).toContain("**3** units");
    expect(md).toContain("## Entry points reached");
    expect(md).toContain("**network**");
  });
});

describe("duplicate ids", () => {
  it("keeps the first id plain and suffixes later redefinitions", async () => {
    const units = await indexFile({ path: "a.py", lang: "python", source: "def f():\n    pass\n\ndef f():\n    pass\n" });
    expect(units.map((u) => u.id)).toEqual(["a.py#f", "a.py#f~2"]);
  });
});

describe("new sensitive tags", () => {
  it("tags process execution and pool queries", async () => {
    const units = await indexFile({ path: "a.ts", lang: "typescript", source: `function a() { execSync("ls"); }\nfunction b() { pool.query("x"); }\nfunction c() { re.exec(s); }` });
    const g = buildGraph(units);
    const { computeSignals } = await import("../src/index.js");
    const tags = Object.fromEntries(units.map((u) => [u.name, computeSignals(u, g).sensitive]));
    expect(tags.a).toContain("exec");
    expect(tags.b).toContain("database");
    expect(tags.c).not.toContain("exec");
  });
});

describe("tour", () => {
  it("lists entry points, hubs and risky units in order", async () => {
    const { buildTourMarkdown } = await import("../src/index.js");
    const g = await graphOf(SRC);
    const md = buildTourMarkdown(g, g.units, (u) => (u.name === "main" ? "boots the app" : undefined));
    expect(md.indexOf("## 1. Where execution starts")).toBeLessThan(md.indexOf("## 2. What everything leans on"));
    expect(md).toContain("`main` (a.ts:1): boots the app");
    expect(md).toContain("## 4. Where the code lives");
  });
});

describe("blastRadius certainty", () => {
  it("marks callers reached only through a name shared by several functions", async () => {
    const units = [
      ...(await indexFile({ path: "a.ts", source: "export function main() { get(); }\nfunction get() {}\n", lang: "typescript" })),
      ...(await indexFile({ path: "b.ts", source: "export function other() { get(); }\nfunction get() {}\n", lang: "typescript" })),
      ...(await indexFile({ path: "c.ts", source: "export function top() { main(); }\n", lang: "typescript" })),
    ];
    const g = buildGraph(units);
    const r = blastRadius("a.ts#get", g)!;
    // `get` exists twice, so who calls "this" get is a guess; main -> top inherits the doubt
    expect(r.affected.every((n) => n.fuzzy)).toBe(true);
    expect(r.sure).toBe(0);
    const unique = blastRadius("c.ts#top", g)!;
    expect(unique.sure).toBe(unique.affected.length);
  });

  it("counts a caller as sure when the callee name is unique", async () => {
    const r = blastRadius("a.ts#save", await graphOf(SRC))!;
    expect(r.sure).toBe(3);
    expect(r.affected.every((n) => !n.fuzzy)).toBe(true);
  });
});
