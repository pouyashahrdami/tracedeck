import { describe, it, expect } from "vitest";
import { foldersBottomUp, buildTreePrompt } from "../src/index.js";

const u = (path: string) => ({ path });

describe("foldersBottomUp", () => {
  it("lists every folder holding code under the root, deepest first, root last", () => {
    const units = [u("src/a/x.ts"), u("src/a/b/y.ts"), u("src/a/b/c/z.ts"), u("src/other/o.ts"), u("lib/l.ts")];
    expect(foldersBottomUp("src/a", units)).toEqual(["src/a/b/c", "src/a/b", "src/a"]);
  });

  it("includes folders that only contain subfolders' code, and excludes the repo root", () => {
    const units = [u("src/a/b/y.ts"), u("top.ts")];
    expect(foldersBottomUp(".", units)).toEqual(["src/a/b", "src/a", "src"]);
  });
});

describe("buildTreePrompt", () => {
  const prompt = buildTreePrompt({
    folder: "src/a",
    system: "CARD SCHEMA HERE",
    functions: [{ id: "src/a/b/y.ts#why", outPath: ".tracedeck/inbox/abc.json" }],
    folders: ["src/a/b", "src/a"],
  });

  it("explains functions first, then folders in the order given", () => {
    const fn = prompt.indexOf("src/a/b/y.ts#why");
    const deep = prompt.indexOf(".tracedeck/inbox/folder-src_a_b.json");
    const top = prompt.indexOf(".tracedeck/inbox/folder-src_a.json");
    expect(fn).toBeGreaterThan(-1);
    expect(fn).toBeLessThan(deep);
    expect(deep).toBeLessThan(top);
  });

  it("carries the card schema and where each function card goes", () => {
    expect(prompt).toContain("CARD SCHEMA HERE");
    expect(prompt).toContain("src/a/b/y.ts#why -> .tracedeck/inbox/abc.json");
  });

  it("omits the function step when every function already has a card", () => {
    const p = buildTreePrompt({ folder: "src/a", system: "S", functions: [], folders: ["src/a"] });
    expect(p).not.toContain("function card");
    expect(p).toContain("folder-src_a.json");
  });
});
