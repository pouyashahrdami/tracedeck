import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Graph } from "./graph.js";
import { writeFileAtomic } from "./sourceFiles.js";
import type { Unit } from "./types.js";

export interface FolderCard {
  path: string;
  role: string;
  keyFiles: string[];
  dependsOnFolders: string[];
  usedByFolders: string[];
}

export interface StoredFolderCard {
  card: FolderCard;
  fingerprint: string;
  model: string;
  createdAt: string;
}

export interface FolderCardHit extends StoredFolderCard {
  status: "fresh" | "stale";
}

export interface FolderStore {
  get(folderPath: string, units: Pick<Unit, "id" | "path" | "bodyHash">[]): FolderCardHit | undefined;
  put(folderPath: string, units: Pick<Unit, "id" | "path" | "bodyHash">[], card: FolderCard, meta: { model: string }): void;
}

export function folderKey(folderPath: string): string {
  const norm = folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "") || "root";
  return norm.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function unitsInFolder<T extends Pick<Unit, "path">>(folderPath: string, units: T[]): T[] {
  const norm = folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!norm || norm === ".") return units;
  const prefix = `${norm}/`;
  return units.filter((u) => {
    const p = u.path.replace(/\\/g, "/");
    return p.startsWith(prefix);
  });
}

export function computeFolderFingerprint(folderPath: string, units: Pick<Unit, "id" | "path" | "bodyHash">[]): string {
  const entries = unitsInFolder(folderPath, units)
    .map((u) => `${u.id}:${u.bodyHash}`)
    .sort();
  return createHash("sha256").update(entries.join("\n")).digest("hex").slice(0, 16);
}

/** File-backed store under `<dir>/folders/<folderKey>.json`. */
export function createFolderStore(dir: string): FolderStore {
  const foldersDir = path.join(dir, "folders");
  const fileFor = (folderPath: string) => path.join(foldersDir, `${folderKey(folderPath)}.json`);

  return {
    get(folderPath, units) {
      const file = fileFor(folderPath);
      if (!existsSync(file)) return undefined;
      try {
        const stored = JSON.parse(readFileSync(file, "utf8")) as StoredFolderCard;
        const fp = computeFolderFingerprint(folderPath, units);
        return { ...stored, status: stored.fingerprint === fp ? "fresh" : "stale" };
      } catch {
        return undefined;
      }
    },
    put(folderPath, units, card, meta) {
      mkdirSync(foldersDir, { recursive: true });
      const stored: StoredFolderCard = {
        card,
        fingerprint: computeFolderFingerprint(folderPath, units),
        model: meta.model,
        createdAt: new Date().toISOString(),
      };
      writeFileAtomic(fileFor(folderPath), JSON.stringify(stored, null, 2));
    },
  };
}

export function parseFolderCard(raw: string): { ok: true; card: FolderCard } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    parsed = JSON.parse(cleaned);
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!parsed || typeof parsed !== "object") return { ok: false, error: "Expected JSON object" };
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.path !== "string" || !obj.path.trim()) return { ok: false, error: "Missing 'path' string" };
  if (typeof obj.role !== "string" || !obj.role.trim()) return { ok: false, error: "Missing 'role' string" };
  const strArr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    ok: true,
    card: {
      path: obj.path.trim(),
      role: obj.role.trim(),
      keyFiles: strArr(obj.keyFiles),
      dependsOnFolders: strArr(obj.dependsOnFolders),
      usedByFolders: strArr(obj.usedByFolders),
    },
  };
}

export function ingestFolderInbox({
  dir,
  units,
  store,
  model = "external-ai",
}: {
  dir: string;
  units: Pick<Unit, "id" | "path" | "bodyHash">[];
  store: FolderStore;
  model?: string;
}): { accepted: string[]; rejected: { file: string; error: string }[] } {
  const inbox = path.join(dir, "inbox");
  const result = { accepted: [] as string[], rejected: [] as { file: string; error: string }[] };
  if (!existsSync(inbox)) return result;

  for (const file of readdirSync(inbox).filter((f) => f.startsWith("folder-") && f.endsWith(".json"))) {
    const full = path.join(inbox, file);
    const parsed = parseFolderCard(readFileSync(full, "utf8"));
    if (parsed.ok) {
      store.put(parsed.card.path, units, parsed.card, { model });
      result.accepted.push(parsed.card.path);
      unlinkSync(full);
    } else {
      mkdirSync(path.join(dir, "rejected"), { recursive: true });
      renameSync(full, path.join(dir, "rejected", file));
      result.rejected.push({ file, error: parsed.error });
    }
  }
  return result;
}

/** The instruction block shared by single-folder and whole-tree prompts. */
export function folderSchemaLines(folderPath: string, inboxFile: string): string[] {
  return [
    `Write a single JSON file to \`${inboxFile}\` with this exact schema (no markdown fences):`,
    `{`,
    `  "path": "${folderPath}",`,
    `  "role": "1-2 concise sentences explaining what this folder/package owns.",`,
    `  "keyFiles": ["top 2-4 entry/important file paths"],`,
    `  "dependsOnFolders": ["folder paths"],`,
    `  "usedByFolders": ["folder paths"]`,
    `}`,
  ];
}

export function buildFolderPrompt(
  folderPath: string,
  units: Unit[],
  graph: Graph,
  summaries: Map<string, string>,
): { inboxFile: string; prompt: string } {
  const inFolder = unitsInFolder(folderPath, units);
  const files = [...new Set(inFolder.map((u) => u.path))].sort();
  const dependsOn = new Set<string>();
  const usedBy = new Set<string>();
  const norm = folderPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const isInside = (p: string) => p.replace(/\\/g, "/").startsWith(`${norm}/`);

  for (const u of inFolder) {
    for (const c of graph.calleesOf(u.id)) {
      if (!isInside(c.path)) dependsOn.add(path.posix.dirname(c.path.replace(/\\/g, "/")));
    }
    for (const c of graph.callersOf(u.id)) {
      if (!isInside(c.path)) usedBy.add(path.posix.dirname(c.path.replace(/\\/g, "/")));
    }
  }

  const fileLines = files.slice(0, 20).map((f) => {
    const fUnits = inFolder.filter((u) => u.path === f && u.kind !== "class").slice(0, 6);
    const unitDesc = fUnits
      .map((u) => `${u.qualifiedName}${summaries.get(u.id) ? ` (${summaries.get(u.id)})` : ""}`)
      .join(", ");
    return `- ${f}: ${unitDesc || "(no units)"}`;
  });

  const inboxFile = `.tracedeck/inbox/folder-${folderKey(folderPath)}.json`;
  const prompt = [
    `Summarize the architectural role of folder \`${folderPath}\` for a developer learning this codebase.`,
    ``,
    `Files in folder (${files.length} total):`,
    ...fileLines,
    ``,
    `Depends on folders: ${[...dependsOn].join(", ") || "none"}`,
    `Used by folders: ${[...usedBy].join(", ") || "none"}`,
    ``,
    ...folderSchemaLines(folderPath, inboxFile),
  ].join("\n");

  return { inboxFile, prompt };
}
