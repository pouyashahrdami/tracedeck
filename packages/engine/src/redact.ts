const KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const TOKENS = /\b(?:AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{36,}|xox[baprs]-[A-Za-z0-9-]{10,})/g;
const ASSIGNED = /((?:api[_-]?key|secret|token|passw(?:or)?d|private[_-]?key)["']?\s*[:=]\s*)(["'])[^"'\n]{8,}\2/gi;

/** Masks key-like strings so they never land in cards or prompts. Heuristic, not a scanner. */
export function redactSecrets(text: string): string {
  return text
    .replace(KEY_BLOCK, "[REDACTED PRIVATE KEY]")
    .replace(TOKENS, "[REDACTED]")
    .replace(ASSIGNED, "$1$2[REDACTED]$2");
}
