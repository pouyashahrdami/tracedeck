import type { Card, CardInput, CardOutput, LLMProvider, Relation } from "./card.js";
import type { ContextPack } from "./packContext.js";
import type { Unit } from "./types.js";

const SYSTEM = `You explain source code to developers who are new to a codebase.
Reply with ONE JSON object and nothing else, with these keys:
summary (one line), purpose, problemSolved, sideEffects (string[]),
relations ([{unit, role: "calls"|"calledBy", note}]), criticalityReason,
gotchas (string[]), confidence (0-1),
and optional inputs ([{name, source, note}]), outputs ({type, description}),
effects (short tags like "Reads FS", "Network", "Mutates State", "Pure").
Rules: be concrete, do not invent behavior that is not in the code, and only
reference units by the exact ids listed in the context.`;

export interface SynthesizeInput {
  unit: Unit;
  pack: ContextPack;
  provider: LLMProvider;
}

export async function synthesizeCard({ unit, pack, provider }: SynthesizeInput): Promise<Card> {
  const allowed = new Set([...pack.callees, ...pack.callers]);
  const { system, user } = buildPrompt(unit, pack);

  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = attempt === 0 ? user : `${user}\n\nYour previous reply was invalid: ${lastError}. Reply with only the JSON object.`;
    const raw = await provider.complete({ system, user: prompt });
    const parsed = parseCard(raw);
    if (parsed.ok) {
      return { ...parsed.card, relations: parsed.card.relations.filter((r) => allowed.has(r.unit)) };
    }
    lastError = parsed.error;
  }
  throw new Error(`Invalid card from ${provider.id}: ${lastError}`);
}

export function buildPrompt(unit: Unit, pack: ContextPack, opts: { outPath?: string } = {}): { system: string; user: string } {
  const allowed = new Set([...pack.callees, ...pack.callers]);
  const parts = [
    pack.text,
    `Units you may reference in relations: ${[...allowed].join(", ") || "(none)"}`,
    `Explain unit ${unit.id}.`,
  ];
  if (opts.outPath) {
    parts.push(`Write the JSON object to the file ${opts.outPath} (create folders if needed). Do not modify any other file.`);
  }
  return { system: SYSTEM, user: parts.join("\n\n") };
}

export function buildFollowUpPrompt(
  unit: Unit,
  pack: ContextPack,
  question: string,
  card?: Card,
): { system: string; user: string } {
  const parts = [pack.text];
  if (card) {
    parts.push(
      `Existing TraceDeck card for ${unit.id}:\n${JSON.stringify(
        {
          summary: card.summary,
          purpose: card.purpose,
          problemSolved: card.problemSolved,
          inputs: card.inputs,
          outputs: card.outputs,
          sideEffects: card.sideEffects,
          gotchas: card.gotchas,
        },
        null,
        2,
      )}`,
    );
  }
  parts.push(`Question about ${unit.id}: ${question}`);
  return {
    system: "You are helping a developer understand this specific function in context. Answer concisely and concretely using only facts visible in the code and relations.",
    user: parts.join("\n\n"),
  };
}

export type Parsed = { ok: true; card: Card } | { ok: false; error: string };

export function parseCard(raw: string): Parsed {
  const text = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false, error: "not valid JSON" };
  }
  if (typeof v !== "object" || v === null) return { ok: false, error: "not a JSON object" };
  const o = v as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : undefined);
  const strs = (k: string) =>
    Array.isArray(o[k]) && (o[k] as unknown[]).every((x) => typeof x === "string") ? (o[k] as string[]) : undefined;

  for (const k of ["summary", "purpose", "problemSolved", "criticalityReason"]) {
    if (str(k) === undefined) return { ok: false, error: `missing or non-string "${k}"` };
  }
  const sideEffects = strs("sideEffects");
  const gotchas = strs("gotchas");
  if (!sideEffects) return { ok: false, error: `"sideEffects" must be string[]` };
  if (!gotchas) return { ok: false, error: `"gotchas" must be string[]` };
  if (typeof o.confidence !== "number" || o.confidence < 0 || o.confidence > 1) {
    return { ok: false, error: `"confidence" must be a number 0-1` };
  }
  if (!Array.isArray(o.relations)) return { ok: false, error: `"relations" must be an array` };
  const relations: Relation[] = [];
  for (const r of o.relations as Record<string, unknown>[]) {
    if (typeof r?.unit !== "string" || (r.role !== "calls" && r.role !== "calledBy") || typeof r.note !== "string") {
      return { ok: false, error: `bad relation entry` };
    }
    relations.push({ unit: r.unit, role: r.role, note: r.note });
  }
  let inputs: CardInput[] | undefined;
  if (o.inputs !== undefined && o.inputs !== null) {
    if (!Array.isArray(o.inputs)) return { ok: false, error: `"inputs" must be an array` };
    inputs = [];
    for (const item of o.inputs as Record<string, unknown>[]) {
      if (typeof item?.name !== "string" || typeof item?.source !== "string" || typeof item?.note !== "string") {
        return { ok: false, error: `bad input entry` };
      }
      inputs.push({ name: item.name, source: item.source, note: item.note });
    }
  }
  let outputs: CardOutput | undefined;
  if (o.outputs !== undefined && o.outputs !== null) {
    const out = o.outputs as Record<string, unknown>;
    if (typeof out !== "object" || out === null || typeof out.type !== "string" || typeof out.description !== "string") {
      return { ok: false, error: `"outputs" must be {type, description}` };
    }
    outputs = { type: out.type, description: out.description };
  }
  let effects: string[] | undefined;
  if (o.effects !== undefined && o.effects !== null) {
    effects = strs("effects");
    if (!effects) return { ok: false, error: `"effects" must be string[]` };
  }
  return {
    ok: true,
    card: {
      summary: str("summary")!,
      purpose: str("purpose")!,
      problemSolved: str("problemSolved")!,
      sideEffects,
      relations,
      criticalityReason: str("criticalityReason")!,
      gotchas,
      confidence: o.confidence,
      ...(inputs ? { inputs } : {}),
      ...(outputs ? { outputs } : {}),
      ...(effects ? { effects } : {}),
    },
  };
}
