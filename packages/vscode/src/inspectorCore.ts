import type { Unit } from "../../engine/src/index.js";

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
