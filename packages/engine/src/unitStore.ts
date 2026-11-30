import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Unit } from "./types.js";
import type { UnitCache } from "./indexFiles.js";

const FORMAT = 1;

type Files = Record<string, { stamp: string; units: Unit[] }>;

/**
 * Reads `<dir>/units.json`. `tag` identifies the build that wrote it (extension version): units are only valid for the
 * analysis code that produced them, so another tag, another format, or a damaged file is just a cold cache.
 */
export function loadUnitCache(dir: string, tag: string): UnitCache {
  try {
    const data = JSON.parse(readFileSync(path.join(dir, "units.json"), "utf8")) as { format: number; tag: string; files: Files };
    if (data.format !== FORMAT || data.tag !== tag) return new Map();
    const ok = Object.entries(data.files).filter(([, v]) => typeof v?.stamp === "string" && Array.isArray(v.units));
    return new Map(ok);
  } catch {
    return new Map();
  }
}

/** Atomic write (temp + rename) so a reader never sees a half-written file while the editor and CLI both save. */
export function saveUnitCache(dir: string, cache: UnitCache, tag: string): void {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "units.json");
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; // unique per writer: subagents run in parallel
  try {
    writeFileSync(tmp, JSON.stringify({ format: FORMAT, tag, files: Object.fromEntries(cache) }));
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
