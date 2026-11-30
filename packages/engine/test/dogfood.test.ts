import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildGraph, indexFiles, EXT_LANG, findDeadCode, findCycles, sqlLineage, type IndexFilesInput } from "../src/index.js";

// Runs the whole pipeline on this repo's own code: crashes on real-world input fail here, not in users' editors.
const repoRoot = path.resolve(__dirname, "../../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (EXT_LANG[path.extname(e.name)]) out.push(full);
  }
  return out;
}

describe("dogfood: index and analyse this repository", () => {
  it("indexes every source file and builds the graph without throwing", async () => {
    const files: IndexFilesInput[] = walk(path.join(repoRoot, "packages")).map((abs) => ({
      path: path.relative(repoRoot, abs).split(path.sep).join("/"),
      lang: EXT_LANG[path.extname(abs)]!,
      stamp: "1",
      read: () => readFileSync(abs, "utf8"),
    }));
    expect(files.length).toBeGreaterThan(50);
    const { units, failed } = await indexFiles(files, new Map());
    expect(failed).toEqual([]);
    expect(units.length).toBeGreaterThan(200);
    const graph = buildGraph(units);
    expect(() => { findDeadCode(graph); findCycles(graph); sqlLineage(graph); }).not.toThrow();
  });
});
