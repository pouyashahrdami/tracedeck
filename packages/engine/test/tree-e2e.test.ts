import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  indexFiles, buildTreePrompt, foldersBottomUp, ingestInbox, ingestFolderInbox, createCardStore, createFolderStore, unitKey,
  type UnitCache, type Unit,
} from "../src/index.js";

const SRC: Record<string, string> = {
  "src/app/index.ts": `import { login } from "./auth/login";\nexport function main() { return login("u"); }\n`,
  "src/app/auth/login.ts": `import { sign } from "./tokens/sign";\nexport function login(u: string) { return sign(u); }\n`,
  "src/app/auth/tokens/sign.ts": `export function sign(u: string) { return "t:" + u; }\n`,
  "src/other/misc.ts": `export function misc() { return 1; }\n`,
};

const CARD = { summary: "s", purpose: "p", problemSolved: "q", sideEffects: [], relations: [], criticalityReason: "c", gotchas: [], confidence: 0.8 };
const FOLDER = (p: string) => ({ path: p, role: "owns " + p, keyFiles: [], dependsOnFolders: [], usedByFolders: [] });

function setup() {
  const repo = mkdtempSync(path.join(tmpdir(), "tree-e2e-"));
  const write = (rel: string, src: string) => { mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); writeFileSync(path.join(repo, rel), src); };
  for (const [rel, src] of Object.entries(SRC)) write(rel, src);
  const dir = path.join(repo, ".tracedeck");
  const cache: UnitCache = new Map();
  const index = async () => (await indexFiles(Object.keys(SRC).map((rel) => {
    const src = readFileSync(path.join(repo, rel), "utf8");
    return { path: rel, lang: "typescript" as const, stamp: `${src.length}:${src}`, read: () => src };
  }), cache)).units;
  return { repo, dir, write, index };
}

/** Does what the prompt tells an agent to do, reading only the prompt text. */
function playAgent(prompt: string, repo: string) {
  mkdirSync(path.join(repo, ".tracedeck", "inbox"), { recursive: true }); // the extension creates this before sending
  for (const m of prompt.matchAll(/^(\S+#\S+) -> (\S+\.json)$/gm)) writeFileSync(path.join(repo, m[2]!), JSON.stringify(CARD));
  for (const m of prompt.matchAll(/Write a single JSON file to `([^`]+)`[\s\S]*?"path": "([^"]+)"/g)) writeFileSync(path.join(repo, m[1]!), JSON.stringify(FOLDER(m[2]!)));
}

const treePrompt = (folder: string, units: Unit[], cards: ReturnType<typeof createCardStore>, folders: ReturnType<typeof createFolderStore>) =>
  buildTreePrompt({
    folder,
    system: "SCHEMA",
    functions: units.filter((u) => folder === "." || u.path.startsWith(folder + "/")).filter((u) => cards.get(u)?.status !== "fresh")
      .map((u) => ({ id: u.id, outPath: `.tracedeck/inbox/${unitKey(u.id)}.json` })),
    folders: foldersBottomUp(folder, units).filter((f) => folders.get(f, units)?.status !== "fresh"),
  });

describe("explain a nested folder tree end to end", () => {
  it("one prompt fills every function and folder card, and a later edit makes only its path stale", async () => {
    const { repo, dir, write, index } = setup();
    const cards = createCardStore(dir);
    const folders = createFolderStore(dir);

    let units = await index();
    const prompt = treePrompt("src/app", units, cards, folders);
    expect(prompt).not.toContain("misc"); // outside the chosen folder
    playAgent(prompt, repo);

    const a = ingestInbox({ dir, units, store: cards });
    const f = ingestFolderInbox({ dir, units, store: folders });
    expect(a.rejected).toEqual([]);
    expect(f.rejected).toEqual([]);
    expect(a.accepted.sort()).toEqual(["src/app/auth/login.ts#login", "src/app/auth/tokens/sign.ts#sign", "src/app/index.ts#main"]);
    expect(f.accepted.sort()).toEqual(["src/app", "src/app/auth", "src/app/auth/tokens"]);
    expect(units.filter((u) => u.path.startsWith("src/app")).every((u) => cards.get(u)?.status === "fresh")).toBe(true);
    expect(treePrompt("src/app", units, cards, folders)).not.toContain("->"); // nothing left to do

    // Branch switch: only sign.ts differs.
    write("src/app/auth/tokens/sign.ts", `export function sign(u: string) { return "v2:" + u; }\n`);
    units = await index();
    const again = treePrompt("src/app", units, cards, folders);
    expect(again.match(/^\S+#\S+ -> /gm)).toEqual(["src/app/auth/tokens/sign.ts#sign -> "]);
    expect([...again.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual(["src/app/auth/tokens", "src/app/auth", "src/app"]);

    // Switching back makes the old cards fresh again: nothing to redo.
    write("src/app/auth/tokens/sign.ts", SRC["src/app/auth/tokens/sign.ts"]!);
    units = await index();
    expect(treePrompt("src/app", units, cards, folders)).not.toContain("->");
  });
});
