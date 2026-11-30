import path from "node:path";
import { folderKey, folderSchemaLines } from "./folderCard.js";
import type { Unit } from "./types.js";

/** Every folder under `root` that holds code, deepest first, so a parent is written after its children. */
export function foldersBottomUp(root: string, units: Pick<Unit, "path">[]): string[] {
  const norm = root.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const inside = (d: string) => !norm || norm === "." || d === norm || d.startsWith(`${norm}/`);
  const folders = new Set<string>();
  for (const u of units) {
    for (let d = path.posix.dirname(u.path.replace(/\\/g, "/")); d !== "." && d !== "/" && inside(d); d = path.posix.dirname(d)) folders.add(d);
  }
  return [...folders].sort((a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b));
}

export interface TreePromptInput {
  folder: string;
  /** Card-writing instructions for one function (same text single asks use). */
  system: string;
  functions: { id: string; outPath: string }[];
  /** Folders to write cards for, in the order they must be written. */
  folders: string[];
}

/** One prompt that has the agent explain a whole subtree: functions first, then folder cards bottom-up. */
export function buildTreePrompt({ folder, system, functions, folders }: TreePromptInput): string {
  const lines = [`Explain everything under \`${folder}\` so a developer can learn it. Work through all of it yourself, reading the code in this repo; do not stop to ask.`, ``];
  let step = 1;
  if (functions.length) {
    lines.push(
      `Step ${step++}: write one function card per line below (\`function id -> output file\`). The id is \`path#name\`; open that file and read the function, its callers and callees. Rules for every card:`,
      ``,
      system,
      ``,
      ...functions.map((f) => `${f.id} -> ${f.outPath}`),
      ``,
    );
  }
  if (folders.length) {
    lines.push(
      `Step ${step}: ${functions.length ? "after the function cards, " : ""}write one folder card per folder below, in this order (children before parents, so each can build on its children's summaries).`,
      ``,
      ...folders.flatMap((f) => [`## ${f}`, ...folderSchemaLines(f, `.tracedeck/inbox/folder-${folderKey(f)}.json`), ``]),
    );
  }
  return lines.join("\n");
}
