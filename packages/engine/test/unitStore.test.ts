import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadUnitCache, saveUnitCache, findUnits, indexFile, buildGraph, type UnitCache } from "../src/index.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "td-units-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("unit cache on disk", () => {
  it("round-trips and leaves no temp file behind", async () => {
    const units = await indexFile({ path: "a.ts", source: "function f(){ g() }\nfunction g(){}", lang: "typescript" });
    const cache: UnitCache = new Map([["a.ts", { stamp: "1:2", units }]]);
    saveUnitCache(dir, cache, "v1");
    expect(loadUnitCache(dir, "v1").get("a.ts")).toEqual({ stamp: "1:2", units });
    expect(readdirSync(dir)).toEqual(["units.json"]);
  });

  it("starts empty when missing, corrupt, or from another format version", () => {
    expect(loadUnitCache(dir, "v1").size).toBe(0);
    writeFileSync(path.join(dir, "units.json"), "{nope");
    expect(loadUnitCache(dir, "v1").size).toBe(0);
    writeFileSync(path.join(dir, "units.json"), JSON.stringify({ format: 999, tag: "v1", files: {} }));
    expect(loadUnitCache(dir, "v1").size).toBe(0);
  });

  it("ignores a cache written by another build, and drops damaged entries", async () => {
    const units = await indexFile({ path: "a.ts", source: "function f(){}", lang: "typescript" });
    saveUnitCache(dir, new Map([["a.ts", { stamp: "1:2", units }]]), "v1");
    expect(loadUnitCache(dir, "v2").size).toBe(0);
    writeFileSync(path.join(dir, "units.json"), JSON.stringify({ format: 1, tag: "v1", files: { "a.ts": { stamp: "1:2", units }, "b.ts": { stamp: 5 } } }));
    expect([...loadUnitCache(dir, "v1").keys()]).toEqual(["a.ts"]);
  });
});

describe("findUnits", () => {
  it("matches id exactly, then qualified name, then plain name", async () => {
    const units = await indexFile({ path: "a.ts", source: "class A { save(){} }\nfunction save(){}", lang: "typescript" });
    const g = buildGraph(units);
    expect(findUnits(g, "a.ts#save").map((u) => u.id)).toEqual(["a.ts#save"]);
    expect(findUnits(g, "A.save").map((u) => u.qualifiedName)).toEqual(["A.save"]);
    expect(findUnits(g, "save").length).toBe(2);
    expect(findUnits(g, "nope")).toEqual([]);
  });
});
