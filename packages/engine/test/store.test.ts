import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCardStore, type Card, type Unit } from "../src/index.js";

const card: Card = {
  summary: "s", purpose: "p", problemSolved: "q", sideEffects: [], relations: [],
  criticalityReason: "r", gotchas: [], confidence: 0.5,
};
const unit = (hash: string): Unit => ({ id: "a.ts#f", bodyHash: hash } as Unit);

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "atlas-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("CardStore", () => {
  it("returns undefined for a unit that was never explained", () => {
    expect(createCardStore(dir).get(unit("h1"))).toBeUndefined();
  });

  it("returns a fresh card while the body hash is unchanged", () => {
    const store = createCardStore(dir);
    store.put(unit("h1"), card, { model: "fake" });
    const hit = store.get(unit("h1"))!;
    expect(hit.status).toBe("fresh");
    expect(hit.card).toEqual(card);
    expect(hit.model).toBe("fake");
  });

  it("marks the card stale, but still returns it, after the body changes", () => {
    const store = createCardStore(dir);
    store.put(unit("h1"), card, { model: "fake" });
    const hit = store.get(unit("h2"))!;
    expect(hit.status).toBe("stale");
    expect(hit.card).toEqual(card);
  });

  it("persists across store instances", () => {
    createCardStore(dir).put(unit("h1"), card, { model: "fake" });
    expect(createCardStore(dir).get(unit("h1"))!.status).toBe("fresh");
  });

  it("writes only inside its own directory", () => {
    createCardStore(dir).put(unit("h1"), card, { model: "fake" });
    expect(existsSync(path.join(dir, "cards.json"))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(dir, "cards.json"), "utf8"))["a.ts#f"].bodyHash).toBe("h1");
  });

  it("putBatch persists multiple cards in a single write", () => {
    const store = createCardStore(dir);
    store.putBatch!([
      { unit: { id: "a.ts#f1", bodyHash: "h1" }, card, meta: { model: "fake" } },
      { unit: { id: "a.ts#f2", bodyHash: "h2" }, card, meta: { model: "fake" } },
    ]);
    const reloaded = createCardStore(dir);
    expect(reloaded.get({ id: "a.ts#f1", bodyHash: "h1" })?.status).toBe("fresh");
    expect(reloaded.get({ id: "a.ts#f2", bodyHash: "h2" })?.status).toBe("fresh");
  });
});

describe("CardStore corruption", () => {
  it("backs up an unreadable cards.json and starts empty instead of throwing", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "cards.json"), "{ truncated");
    let backup = "";
    const store = createCardStore(dir, (b) => { backup = b; });
    expect(store.get(unit("h1"))).toBeUndefined();
    expect(existsSync(backup)).toBe(true);
    store.put(unit("h1"), card, { model: "fake" });
    expect(store.get(unit("h1"))!.status).toBe("fresh");
  });
});
