import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadVerdict, parseVerdict } from "../src/verdict.js";

const good = { base: "main", items: [{ unit: "a.ts#f", level: "high", why: "moves money", check: "cents vs dollars", confidence: 0.8 }] };

describe("parseVerdict", () => {
  it("accepts a valid verdict and normalises the level", () => {
    const r = parseVerdict(JSON.stringify(good));
    expect(r.ok && r.verdict.items[0]).toMatchObject({ unit: "a.ts#f", level: "HIGH", check: "cents vs dollars" });
  });

  it("rejects, with a message the agent can act on", () => {
    const bad = (item: object) => parseVerdict(JSON.stringify({ items: [item] }));
    expect(parseVerdict("{nope")).toMatchObject({ ok: false });
    expect(parseVerdict("{}")).toMatchObject({ ok: false });
    expect(bad({ unit: "a#b", level: "LOW" })).toMatchObject({ ok: false, error: expect.stringContaining("why is required") });
    expect(bad({ unit: "a#b", level: "LOW", why: "  " })).toMatchObject({ ok: false });
    expect(bad({ unit: "a#b", level: "SEVERE", why: "x" })).toMatchObject({ ok: false, error: expect.stringContaining("level") });
    expect(bad({ level: "LOW", why: "x" })).toMatchObject({ ok: false, error: expect.stringContaining("unit") });
    expect(bad({ unit: "a#b", level: "LOW", why: "x", confidence: 3 })).toMatchObject({ ok: false });
  });
});

describe("loadVerdict", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "td-verdict-"));
    mkdirSync(path.join(tmp, ".tracedeck"));
    writeFileSync(path.join(tmp, "a.ts"), "x");
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));
  const dir = () => path.join(tmp, ".tracedeck");
  const units = [{ id: "a.ts#f", path: "a.ts" }];

  it("returns nothing without a file, and a problem for a broken one", () => {
    expect(loadVerdict(dir(), tmp, units)).toEqual({});
    writeFileSync(path.join(dir(), "verdict.json"), "[]");
    expect(loadVerdict(dir(), tmp, units).problem).toContain("verdict.json");
  });

  it("flags unknown ids and units edited after the verdict was written", () => {
    writeFileSync(path.join(dir(), "verdict.json"), JSON.stringify({ items: [...good.items, { unit: "gone.ts#g", level: "LOW", why: "x" }] }));
    const past = new Date(Date.now() - 60_000);
    utimesSync(path.join(tmp, "a.ts"), past, past);
    const fresh = loadVerdict(dir(), tmp, units).verdict!;
    expect(fresh.unknown).toEqual(["gone.ts#g"]);
    expect(fresh.stale.size).toBe(0);
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(tmp, "a.ts"), later, later);
    expect(loadVerdict(dir(), tmp, units).verdict!.stale.has("a.ts#f")).toBe(true);
  });
});
