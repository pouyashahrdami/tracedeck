import type { Card, LLMProvider } from "./card.js";
import { buildGraph } from "./graph.js";
import { packContext } from "./packContext.js";
import type { CardStore } from "./store.js";
import { synthesizeCard } from "./synthesize.js";
import type { Unit } from "./types.js";

export interface ExplainFileInput {
  file: string;
  /** All units of the project, so callers and callees resolve across files */
  units: Unit[];
  provider: LLMProvider;
  store: CardStore;
  maxChars?: number;
}

export interface ExplainResult {
  unit: Unit;
  card: Card;
  /** true when a fresh stored card was reused and no model call was made */
  cached: boolean;
}

/** Explains every unit in `file`, callees first, so callers see callee summaries. */
export async function explainFile(input: ExplainFileInput): Promise<ExplainResult[]> {
  const { file, units, provider, store } = input;
  const graph = buildGraph(units);
  const inFile = units.filter((u) => u.path === file);
  const ids = new Set(inFile.map((u) => u.id));

  const ordered: Unit[] = [];
  const seen = new Set<string>();
  const visit = (u: Unit) => {
    if (seen.has(u.id)) return;
    seen.add(u.id);
    for (const c of graph.calleesOf(u.id)) if (ids.has(c.id)) visit(c);
    ordered.push(u);
  };
  inFile.forEach(visit);

  const summaryFor = (u: Unit) => store.get(u)?.card.summary;
  const results: ExplainResult[] = [];
  for (const unit of ordered) {
    const hit = store.get(unit);
    if (hit?.status === "fresh") {
      results.push({ unit, card: hit.card, cached: true });
      continue;
    }
    const summaries = new Map<string, string>();
    for (const c of graph.calleesOf(unit.id)) {
      const s = summaryFor(c);
      if (s) summaries.set(c.id, s);
    }
    const pack = packContext(unit, graph, { maxChars: input.maxChars ?? 24_000, summaries });
    const card = await synthesizeCard({ unit, pack, provider });
    store.put(unit, card, { model: provider.id });
    results.push({ unit, card, cached: false });
  }
  return results;
}
