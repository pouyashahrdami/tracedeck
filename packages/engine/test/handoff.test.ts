import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseCard, buildPrompt, unitKey, ingestInbox, createCardStore, type ContextPack, type Unit } from "../src/index.js";

const unit = { id: "pay.ts#pay", name: "pay", bodyHash: "h1", body: "function pay() {}" } as Unit;
const other = { id: "charge.ts#charge", name: "charge", bodyHash: "h2", body: "" } as Unit;
const pack: ContextPack = { text: "## Unit pay.ts#pay", callees: ["charge.ts#charge"], callers: [], truncated: false };

const good = {
  summary: "Charges an order",
  purpose: "p",
  problemSolved: "q",
  sideEffects: [],
  relations: [
    { unit: "charge.ts#charge", role: "calls", note: "n" },
    { unit: "ghost.ts#ghost", role: "calls", note: "hallucinated" },
  ],
  criticalityReason: "money",
  gotchas: [],
  confidence: 0.9,
};

describe("parseCard", () => {
  it("accepts fenced JSON and rejects bad shapes with a reason", () => {
    const ok = parseCard("```json\n" + JSON.stringify(good) + "\n```");
    expect(ok.ok && ok.card.summary).toBe("Charges an order");
    const bad = parseCard(JSON.stringify({ summary: "x" }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("purpose");
  });
});

describe("buildPrompt", () => {
  it("contains the schema, the context, the allowed ids and the exact output path", () => {
    const p = buildPrompt(unit, pack, { outPath: ".tracedeck/inbox/abc.json" });
    const all = p.system + p.user;
    expect(all).toContain("criticalityReason");
    expect(p.user).toContain("## Unit pay.ts#pay");
    expect(p.user).toContain("charge.ts#charge");
    expect(p.user).toContain(".tracedeck/inbox/abc.json");
  });
  it("asks for a plain JSON reply when there is no output path", () => {
    expect(buildPrompt(unit, pack).user).not.toContain(".tracedeck/inbox");
  });
});

describe("ingestInbox", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "atlas-"));
    mkdirSync(path.join(dir, "inbox"));
  });
  const drop = (name: string, content: string) => writeFileSync(path.join(dir, "inbox", name), content);

  it("stores valid cards for known units, drops unknown relations, and clears the file", () => {
    drop(unitKey(unit.id) + ".json", JSON.stringify(good));
    const store = createCardStore(dir);
    const res = ingestInbox({ dir, units: [unit, other], store });
    expect(res.accepted).toEqual([unit.id]);
    const hit = store.get(unit)!;
    expect(hit.status).toBe("fresh");
    expect(hit.card.relations.map((r) => r.unit)).toEqual(["charge.ts#charge"]);
    expect(existsSync(path.join(dir, "inbox", unitKey(unit.id) + ".json"))).toBe(false);
  });

  it("rejects invalid or unknown files, keeps them aside, and stores nothing", () => {
    drop(unitKey(unit.id) + ".json", "not json");
    drop("zzzz.json", JSON.stringify(good));
    const store = createCardStore(dir);
    const res = ingestInbox({ dir, units: [unit], store });
    expect(res.accepted).toEqual([]);
    expect(res.rejected.map((r) => r.file).sort()).toEqual([unitKey(unit.id) + ".json", "zzzz.json"].sort());
    expect(store.get(unit)).toBeUndefined();
    expect(readdirSync(path.join(dir, "inbox"))).toEqual([]);
    expect(readdirSync(path.join(dir, "rejected")).length).toBe(2);
  });
});
