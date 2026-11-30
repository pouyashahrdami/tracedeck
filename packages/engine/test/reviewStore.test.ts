import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildGraph, buildReviewMarkdown, createReviewStore, indexFile } from "../src/index.js";

const SRC = `function a() {\n  fetch("/a");\n}\nfunction b() {\n  fetch("/b");\n}\n`;
const all = new Map([["a.ts", [[0, 5]] as [number, number][]]]);

describe("review marks", () => {
  it("a mark holds until the function body changes, and survives a reload", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "td-rev-"));
    const units = await indexFile({ path: "a.ts", source: SRC, lang: "typescript" });
    const store = createReviewStore(dir);
    expect(store.isReviewed(units[0]!)).toBe(false);
    store.mark([units[0]!]);
    expect(createReviewStore(dir).isReviewed(units[0]!)).toBe(true);
    expect(store.isReviewed(units[1]!)).toBe(false);

    const edited = await indexFile({ path: "a.ts", source: SRC.replace('"/a"', '"/a2"'), lang: "typescript" });
    expect(store.isReviewed(edited[0]!)).toBe(false); // agent edited it again: the mark is stale
    expect(store.isReviewed(edited[1]!)).toBe(false);
  });

  it("the review list shows what is reviewed and counts what is left", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "td-rev-"));
    const units = await indexFile({ path: "a.ts", source: SRC, lang: "typescript" });
    const store = createReviewStore(dir);
    store.mark([units[0]!]);
    const md = buildReviewMarkdown(units, buildGraph(units), all, { isReviewed: (u) => store.isReviewed(u) });
    const line = (n: string) => md.split("\n").find((l) => l.includes(`\`${n}\``)) ?? "";
    expect(line("a")).toContain("✓ reviewed");
    expect(line("b")).not.toContain("reviewed");
    expect(md).toContain("1 of 2 reviewed");
  });
});
