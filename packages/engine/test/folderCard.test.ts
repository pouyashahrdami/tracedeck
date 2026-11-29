import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { buildFolderPrompt, buildGraph, createFolderStore, indexFile, ingestFolderInbox } from "../src/index.js";

describe("folderCard", () => {
  it("stores, detects staleness on unit change, and ingests folder cards from inbox", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "codeatlas-folder-"));
    try {
      const units = await indexFile({ path: "src/auth/login.ts", source: "export function login() { return 1; }", lang: "typescript" });
      const store = createFolderStore(dir);
      const inbox = path.join(dir, "inbox");
      mkdirSync(inbox, { recursive: true });
      writeFileSync(
        path.join(inbox, "folder-src_auth.json"),
        JSON.stringify({
          path: "src/auth",
          role: "Handles user authentication.",
          keyFiles: ["src/auth/login.ts"],
          dependsOnFolders: [],
          usedByFolders: ["src/api"],
        }),
      );

      const res = ingestFolderInbox({ dir, units, store });
      expect(res.accepted).toEqual(["src/auth"]);

      const fresh = store.get("src/auth", units);
      expect(fresh?.status).toBe("fresh");
      expect(fresh?.card.role).toBe("Handles user authentication.");

      const modifiedUnits = await indexFile({ path: "src/auth/login.ts", source: "export function login() { return 2; }", lang: "typescript" });
      const stale = store.get("src/auth", modifiedUnits);
      expect(stale?.status).toBe("stale");

      const prompt = buildFolderPrompt("src/auth", units, buildGraph(units), new Map());
      expect(prompt.inboxFile).toBe(".codeatlas/inbox/folder-src_auth.json");
      expect(prompt.prompt).toContain("src/auth/login.ts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
