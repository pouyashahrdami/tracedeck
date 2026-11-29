import { describe, it, expect } from "vitest";
import { synthesizeCard, type LLMProvider, type ContextPack, type Unit } from "../src/index.js";

const unit = { id: "pay.ts#pay", name: "pay", body: "function pay() {}" } as Unit;
const pack: ContextPack = { text: "## Unit pay.ts#pay", callees: ["charge.ts#charge"], callers: ["shop.ts#checkout"], truncated: false };

const good = {
  summary: "Charges an order",
  purpose: "Validates then charges",
  problemSolved: "Single entry for taking payment",
  sideEffects: ["Calls payment provider"],
  relations: [
    { unit: "charge.ts#charge", role: "calls", note: "does the charge" },
    { unit: "shop.ts#checkout", role: "calledBy", note: "checkout flow" },
  ],
  criticalityReason: "Handles money",
  gotchas: [],
  confidence: 0.8,
};

function fake(...replies: string[]): LLMProvider & { calls: { system: string; user: string }[] } {
  const calls: { system: string; user: string }[] = [];
  return {
    id: "fake",
    calls,
    async complete(req) {
      calls.push(req);
      const r = replies[Math.min(calls.length - 1, replies.length - 1)];
      return r!;
    },
  };
}

describe("synthesizeCard", () => {
  it("returns a validated card from plain or fenced JSON", async () => {
    const plain = await synthesizeCard({ unit, pack, provider: fake(JSON.stringify(good)) });
    expect(plain.summary).toBe("Charges an order");
    expect(plain.relations).toHaveLength(2);

    const fenced = await synthesizeCard({ unit, pack, provider: fake("```json\n" + JSON.stringify(good) + "\n```") });
    expect(fenced.purpose).toBe("Validates then charges");
  });

  it("sends the context to the model and tells it which ids it may reference", async () => {
    const p = fake(JSON.stringify(good));
    await synthesizeCard({ unit, pack, provider: p });
    expect(p.calls[0]!.user).toContain("## Unit pay.ts#pay");
    expect(p.calls[0]!.user).toContain("charge.ts#charge");
    expect(p.calls[0]!.user).toContain("shop.ts#checkout");
  });

  it("retries once with the validation error when the first reply is invalid", async () => {
    const p = fake("not json at all", JSON.stringify(good));
    const card = await synthesizeCard({ unit, pack, provider: p });
    expect(card.summary).toBe("Charges an order");
    expect(p.calls).toHaveLength(2);
    expect(p.calls[1]!.user.toLowerCase()).toContain("invalid");
  });

  it("throws after a second invalid reply", async () => {
    const p = fake("nope", JSON.stringify({ summary: "x" }));
    await expect(synthesizeCard({ unit, pack, provider: p })).rejects.toThrow(/invalid card/i);
    expect(p.calls).toHaveLength(2);
  });

  it("drops relations that point at units not in the context", async () => {
    const bad = { ...good, relations: [...good.relations, { unit: "made/up.ts#ghost", role: "calls", note: "hallucinated" }] };
    const card = await synthesizeCard({ unit, pack, provider: fake(JSON.stringify(bad)) });
    expect(card.relations.map((r) => r.unit)).toEqual(["charge.ts#charge", "shop.ts#checkout"]);
  });
});
