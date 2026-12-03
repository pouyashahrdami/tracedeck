/** The Claude Code Stop hook that keeps an agent working until it has written its review verdict. */
export const HOOK_MARKER = "--require-verdict";

/** `|| exit 0` guards: no launcher (a fresh worktree) must not block; a second stop attempt is always allowed, so the hook can never loop. */
export function hookCommand(base?: string): string {
  const bin = ".tracedeck/bin/tracedeck";
  return `jq -e '.stop_hook_active' >/dev/null && exit 0; [ -x ${bin} ] || exit 0; ${bin} review --check ${HOOK_MARKER}${base ? ` --base ${base}` : ""} 1>&2 || exit 2`;
}

export type HookEdit = { ok: true; text: string; changed: boolean } | { ok: false; error: string };

/** Adds the hook to the text of a `.claude/settings.json` (or creates it), keeping everything else. Never overwrites a file it cannot parse. */
export function addReviewHook(existing: string | undefined, base?: string): HookEdit {
  let settings: { hooks?: { Stop?: { hooks?: { command?: string }[] }[] } } & Record<string, unknown> = {};
  if (existing?.trim()) {
    try {
      settings = JSON.parse(existing);
    } catch (err) {
      return { ok: false, error: `.claude/settings.json is not valid JSON (${err instanceof Error ? err.message : err}); fix it and run this again` };
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return { ok: false, error: ".claude/settings.json is not a JSON object" };
  }
  const stop = settings.hooks?.Stop;
  if (stop !== undefined && !Array.isArray(stop)) return { ok: false, error: '.claude/settings.json: "hooks.Stop" is not a list' };
  if (stop?.some((g) => g.hooks?.some((h) => h.command?.includes(HOOK_MARKER)))) return { ok: true, text: existing!, changed: false };
  settings.hooks = { ...settings.hooks, Stop: [...(stop ?? []), { hooks: [{ type: "command", command: hookCommand(base) } as { command?: string }] }] };
  return { ok: true, text: JSON.stringify(settings, null, 2) + "\n", changed: true };
}
