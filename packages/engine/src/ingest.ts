import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import path from "node:path";
import type { Card } from "./card.js";
import type { CardStore } from "./store.js";
import { parseCard } from "./synthesize.js";
import type { Unit } from "./types.js";

/** Stable, filesystem-safe file name stem for a unit id. */
export function unitKey(id: string): string {
  return createHash("sha1").update(id).digest("hex").slice(0, 12);
}

export interface IngestInput {
  dir: string;
  units: Pick<Unit, "id" | "bodyHash">[];
  store: CardStore;
  model?: string;
}

export interface IngestResult {
  accepted: string[];
  rejected: { file: string; error: string }[];
}

/**
 * Reads `<dir>/inbox/<unitKey>.json` files written by an external AI, validates
 * them, stores valid ones, and moves bad ones to `<dir>/rejected/`.
 */
export function ingestInbox({ dir, units, store, model = "external-ai" }: IngestInput): IngestResult {
  const inbox = path.join(dir, "inbox");
  const result: IngestResult = { accepted: [], rejected: [] };
  if (!existsSync(inbox)) return result;
  const byKey = new Map(units.map((u) => [unitKey(u.id), u]));
  const known = new Set(units.map((u) => u.id));

  const pending: { unit: Pick<Unit, "id" | "bodyHash">; card: Card; meta: { model: string }; full: string }[] = [];
  for (const file of readdirSync(inbox).filter((f) => f.endsWith(".json") && !f.startsWith("folder-"))) {
    const full = path.join(inbox, file);
    const unit = byKey.get(file.slice(0, -5));
    let error: string | undefined;
    if (!unit) {
      error = "no matching unit";
    } else {
      const parsed = parseCard(readFileSync(full, "utf8"));
      if (parsed.ok) {
        const card = { ...parsed.card, relations: parsed.card.relations.filter((r) => known.has(r.unit)) };
        pending.push({ unit, card, meta: { model }, full });
        result.accepted.push(unit.id);
        continue;
      }
      error = parsed.error;
    }
    mkdirSync(path.join(dir, "rejected"), { recursive: true });
    renameSync(full, path.join(dir, "rejected", file));
    result.rejected.push({ file, error });
  }
  if (pending.length > 0) {
    if (store.putBatch) store.putBatch(pending);
    else for (const p of pending) store.put(p.unit, p.card, p.meta);
    for (const p of pending) unlinkSync(p.full);
  }
  return result;
}
