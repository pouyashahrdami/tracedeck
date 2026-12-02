import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import type { Unit } from "./types.js";
import type { UnitCache } from "./indexFiles.js";

const FORMAT = 2;

/**
 * Reads `<dir>/units.json`: one JSON line of header, then one line per file (`[path, stamp, units, imports]`). One line per file
 * because a 20k-file repo is far beyond the engine's maximum string length as a single JSON document.
 * `tag` identifies the build that wrote it (extension version): units are only valid for the analysis code that produced
 * them, so another tag, another format, or a damaged line is just a cold cache for that file.
 */
export function loadUnitCache(dir: string, tag: string): UnitCache {
  const cache: UnitCache = new Map();
  let buf: Buffer;
  try {
    buf = readFileSync(path.join(dir, "units.json"));
  } catch {
    return cache;
  }
  let pos = 0;
  let header = true;
  while (pos < buf.length) {
    let end = buf.indexOf(10, pos);
    if (end < 0) end = buf.length;
    try {
      const row = JSON.parse(buf.toString("utf8", pos, end)) as unknown;
      if (header) {
        const h = row as { format?: number; tag?: string };
        if (h.format !== FORMAT || h.tag !== tag) return cache;
        header = false;
      } else if (Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "string" && Array.isArray(row[2])) {
        const units = row[2] as Unit[];
        // One import table per file, shared by its units as indexFile builds them (also re-shares caches written with a copy per unit).
        const imports = (row[3] as Unit["imports"] | null) ?? units.find((u) => u.imports)?.imports;
        if (imports) for (const u of units) u.imports = imports;
        cache.set(row[0], { stamp: row[1], units });
      }
    } catch {
      if (header) return cache;
    }
    pos = end + 1;
  }
  return cache;
}

/** Atomic write (temp + rename) so a reader never sees a half-written file while the editor and CLI both save. */
export function saveUnitCache(dir: string, cache: UnitCache, tag: string): void {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "units.json");
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`; // unique per writer: subagents run in parallel
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify({ format: FORMAT, tag }) + "\n");
    for (const [p, v] of cache) {
      // A file's import table is shared by all its units; writing it once per unit was most of a big repo's cache.
      const imports = v.units.find((u) => u.imports)?.imports;
      const units = imports ? v.units.map((u) => (u.imports === imports ? { ...u, imports: undefined } : u)) : v.units;
      writeSync(fd, JSON.stringify([p, v.stamp, units, imports ?? null]) + "\n");
    }
    closeSync(fd);
    renameSync(tmp, file);
  } catch (err) {
    try {
      closeSync(fd);
    } catch {
      // already closed
    }
    rmSync(tmp, { force: true });
    throw err;
  }
}
