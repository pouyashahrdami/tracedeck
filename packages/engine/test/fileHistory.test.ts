import { describe, it, expect } from "vitest";
import { buildGraph, buildReviewMarkdown, indexFile, parseFileHistory } from "../src/index.js";

// output of: git log --no-merges --name-only --format=@%an
const LOG = `@ana
src/a.ts
src/b.ts

@bo
src/a.ts

@ana
src/a.ts
`;

describe("parseFileHistory", () => {
  it("counts commits and distinct authors per file", () => {
    const h = parseFileHistory(LOG);
    expect(h.get("src/a.ts")).toEqual({ commits: 3, authors: 2 });
    expect(h.get("src/b.ts")).toEqual({ commits: 1, authors: 1 });
    expect(h.get("nope.ts")).toBeUndefined();
  });
});

describe("review with history", () => {
  it("states the reason next to the score", async () => {
    const units = await indexFile({ path: "src/a.ts", lang: "typescript", source: `function a() {\n  fetch("/a");\n}\n` });
    const md = buildReviewMarkdown(units, buildGraph(units), new Map([["src/a.ts", [[0, 2]]]]), { history: parseFileHistory(LOG), historyDays: 90 });
    expect(md).toContain("3 commits in 90d by 2 authors");
  });
});
