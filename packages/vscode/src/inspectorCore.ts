import type { Card, Unit } from "../../engine/src/index.js";

export function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function linkifySymbols(rawText: string, units: readonly Unit[], currentUnitId: string): string {
  const byName = new Map<string, Unit>();
  for (const u of units) {
    if (u.id === currentUnitId || u.name.length < 3 || u.kind === "class") continue;
    if (!byName.has(u.name)) byName.set(u.name, u);
  }
  if (byName.size === 0) return esc(rawText);

  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const re = new RegExp(`\\b(${names.map(escapeRegExp).join("|")})\\b`, "g");

  let out = "";
  let last = 0;
  for (const match of rawText.matchAll(re)) {
    const idx = match.index ?? 0;
    const name = match[1];
    const target = byName.get(name);
    if (!target) continue;
    out += esc(rawText.slice(last, idx));
    out += `<button type="button" class="sym-link" data-unit-id="${esc(target.id)}">${esc(name)}</button>`;
    last = idx + name.length;
  }
  out += esc(rawText.slice(last));
  return out;
}

export function formatUnitMarkdown(
  unit: Unit,
  card: Card | undefined,
  callers: readonly Unit[],
  callees: readonly Unit[],
): string {
  const sig = `(${(unit.params ?? []).join(", ")})${unit.returnType ? `: ${unit.returnType}` : ""}`;
  const lines: string[] = [
    `### \`${unit.qualifiedName}${sig}\``,
    `Location: \`${unit.path}:${unit.startLine + 1}\``,
    "",
  ];
  if (card) {
    lines.push(card.summary, "");
    if (card.purpose) lines.push(`**Purpose:** ${card.purpose}`, "");
    if (card.effects?.length) lines.push(`**Effects:** ${card.effects.join(", ")}`, "");
    if (card.gotchas.length) {
      lines.push("**Gotchas:**", ...card.gotchas.map((g) => `- ${g}`), "");
    }
  }
  if (callers.length) lines.push(`**Callers (${callers.length}):** ${callers.slice(0, 8).map((c) => `\`${c.name}\``).join(", ")}`);
  if (callees.length) lines.push(`**Callees (${callees.length}):** ${callees.slice(0, 8).map((c) => `\`${c.name}\``).join(", ")}`);
  return lines.join("\n").trim();
}
