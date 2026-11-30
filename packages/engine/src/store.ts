import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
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
  const read = (): Record<string, StoredCard> => {
    if (!existsSync(file)) return {};
    try {
      return JSON.parse(readFileSync(file, "utf8"));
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
      const all = read();
      all[unit.id] = { card, bodyHash: unit.bodyHash, model: meta.model, createdAt: new Date().toISOString() };
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(all, null, 2));
      renameSync(tmp, file); // atomic: a crash mid-write cannot truncate cards.json
    },
  };
}
