import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import type { Card } from "./card.js";
import type { Unit } from "./types.js";

export interface StoredCard {
  card: Card;
  bodyHash: string;
  model: string;
  createdAt: string;
}

export interface CardHit extends StoredCard {
  /** "stale" means the unit's body changed since the card was written */
  status: "fresh" | "stale";
}

export interface CardStore {
  get(unit: Pick<Unit, "id" | "bodyHash">): CardHit | undefined;
  put(unit: Pick<Unit, "id" | "bodyHash">, card: Card, meta: { model: string }): void;
}

/** File-backed store: `<dir>/cards.json`, keyed by unit id. */
export function createCardStore(dir: string, onCorrupt?: (backup: string, err: unknown) => void): CardStore {
  const file = path.join(dir, "cards.json");
  // Re-parsing the whole file per unit makes big repos crawl; reuse the parse until the file changes on disk.
  let cached: { sig: string; data: Record<string, StoredCard> } | undefined;
  const read = (): Record<string, StoredCard> => {
    if (!existsSync(file)) return {};
    try {
      const st = statSync(file);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (cached?.sig === sig) return cached.data;
      const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, StoredCard>;
      cached = { sig, data };
      return data;
    } catch (err) {
      // Keep the unreadable file for recovery and start empty instead of crashing every caller.
      const backup = `${file}.bad`;
      renameSync(file, backup);
      onCorrupt?.(backup, err);
      return {};
    }
  };
  return {
    get(unit) {
      const stored = read()[unit.id];
      if (!stored) return undefined;
      return { ...stored, status: stored.bodyHash === unit.bodyHash ? "fresh" : "stale" };
    },
    put(unit, card, meta) {
      const all = { ...read() };
      all[unit.id] = { card, bodyHash: unit.bodyHash, model: meta.model, createdAt: new Date().toISOString() };
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(all, null, 2));
      renameSync(tmp, file); // atomic: a crash mid-write cannot truncate cards.json
    },
  };
}
