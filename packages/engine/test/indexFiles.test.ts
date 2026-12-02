import { describe, it, expect } from "vitest";
import { indexFiles, type UnitCache } from "../src/index.js";

const file = (path: string, source: string, stamp = "1", reads: string[] = []) => ({
  path,
  lang: "typescript" as const,
  stamp,
  read: () => (reads.push(path), source),
});

describe("indexFiles", () => {
  it("returns units from every file", async () => {
    const { units, failed } = await indexFiles([file("a.ts", "export function a() { return 1; }"), file("b.ts", "export function b() { return 2; }")], new Map());
    expect(units.map((u) => u.id).sort()).toEqual(["a.ts#a", "b.ts#b"]);
    expect(failed).toEqual([]);
  });

  it("does not re-read a file whose stamp is unchanged, but re-reads a changed one", async () => {
    const cache: UnitCache = new Map();
    const reads: string[] = [];
    await indexFiles([file("a.ts", "export function a() {}", "1", reads), file("b.ts", "export function b() {}", "1", reads)], cache);
    reads.length = 0;
    const { units } = await indexFiles([file("a.ts", "export function a() {}", "1", reads), file("b.ts", "export function b2() {}", "2", reads)], cache);
    expect(reads).toEqual(["b.ts"]);
    expect(units.map((u) => u.id).sort()).toEqual(["a.ts#a", "b.ts#b2"]);
  });

  it("yields to the event loop while parsing many files", async () => {
    let ticked = false;
    setImmediate(() => { ticked = true; });
    const many = Array.from({ length: 40 }, (_, i) => file(`f${i}.ts`, `export function f${i}() {}`));
    await indexFiles(many, new Map());
    expect(ticked).toBe(true);
  });

  it("forgets files that are no longer present", async () => {
    const cache: UnitCache = new Map();
    await indexFiles([file("a.ts", "export function a() {}"), file("b.ts", "export function b() {}")], cache);
    const { units } = await indexFiles([file("a.ts", "export function a() {}")], cache);
    expect(units.map((u) => u.id)).toEqual(["a.ts#a"]);
    expect(cache.has("b.ts")).toBe(false);
  });

  it("reports a file that throws and retries it next time", async () => {
    const cache: UnitCache = new Map();
    const boom = { path: "x.ts", lang: "typescript" as const, stamp: "1", read: () => { throw new Error("EACCES"); } };
    const first = await indexFiles([boom, file("a.ts", "export function a() {}")], cache);
    expect(first.failed).toEqual([{ path: "x.ts", error: "EACCES" }]);
    expect(first.units.map((u) => u.id)).toEqual(["a.ts#a"]);
    const second = await indexFiles([file("x.ts", "export function x() {}")], cache);
    expect(second.units.map((u) => u.id)).toEqual(["x.ts#x"]);
  });
});

describe("indexFiles progress", () => {
  it("reports done/total while parsing, never for cache hits", async () => {
    const files = Array.from({ length: 40 }, (_, i) => ({ path: `f${i}.ts`, lang: "typescript" as const, stamp: "1", read: () => `function f${i}(){}` }));
    const seen: [number, number][] = [];
    await indexFiles(files, new Map(), (d, t) => seen.push([d, t]));
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(([d, t]) => t === 40 && d <= 40)).toBe(true);
    const warm = new Map<string, { stamp: string; units: never[] }>(files.map((f) => [f.path, { stamp: "1", units: [] }]));
    const again: unknown[] = [];
    await indexFiles(files, warm, () => again.push(1));
    expect(again).toEqual([]);
  });
});
