import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { addReviewHook, hookCommand } from "../src/reviewHook.js";

describe("addReviewHook", () => {
  it("creates settings, and adds --base only when given", () => {
    const r = addReviewHook(undefined, "main");
    expect(r.ok && r.changed).toBe(true);
    const s = JSON.parse((r as { text: string }).text);
    expect(s.hooks.Stop[0].hooks[0]).toMatchObject({ type: "command" });
    expect(s.hooks.Stop[0].hooks[0].command).toContain("--base main");
    expect(hookCommand()).not.toContain("--base");
  });

  it("keeps the user's other settings and other Stop hooks", () => {
    const before = JSON.stringify({ model: "x", permissions: { allow: ["Bash(ls)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }], PreToolUse: [] } });
    const r = addReviewHook(before);
    const s = JSON.parse((r as { text: string }).text);
    expect(s.model).toBe("x");
    expect(s.permissions.allow).toEqual(["Bash(ls)"]);
    expect(s.hooks.PreToolUse).toEqual([]);
    expect(s.hooks.Stop).toHaveLength(2);
    expect(s.hooks.Stop[0].hooks[0].command).toBe("echo done");
  });

  it("is idempotent", () => {
    const once = addReviewHook(undefined, "main") as { text: string };
    const twice = addReviewHook(once.text, "main");
    expect(twice).toMatchObject({ ok: true, changed: false, text: once.text });
  });

  it("refuses a file it cannot understand instead of overwriting it", () => {
    expect(addReviewHook("{broken")).toMatchObject({ ok: false });
    expect(addReviewHook("[]")).toMatchObject({ ok: false });
    expect(addReviewHook('{"hooks":{"Stop":"x"}}')).toMatchObject({ ok: false });
  });
});

describe("the hook command, run for real", () => {
  const sh = (input: string, cwd: string) => {
    try {
      execFileSync("sh", ["-c", hookCommand("main")], { cwd, input, stdio: ["pipe", "ignore", "ignore"] });
      return 0;
    } catch (e) {
      return (e as { status: number }).status;
    }
  };
  it("never blocks on a second attempt, or where the launcher does not exist", () => {
    expect(sh('{"stop_hook_active":true}', "/")).toBe(0);
    expect(sh('{"stop_hook_active":false}', "/")).toBe(0);
  });
});
