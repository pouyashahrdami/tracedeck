import { describe, expect, it } from "vitest";
import { MAX_INLINE_PROMPT_CHARS, needsSpill, pointerPrompt, resolveAiTarget } from "../src/aiRouterCore.js";

describe("resolveAiTarget", () => {
  it("auto-detects claude, codex, antigravity, cursor, vscode-chat, terminal, and clipboard", () => {
    expect(
      resolveAiTarget("auto", new Set(["workbench.action.chat.open", "claude-vscode.editor.open"]), []),
    ).toMatchObject({ target: "claude", via: "command", command: "claude-vscode.editor.open" });

    expect(
      resolveAiTarget("auto", new Set(["workbench.action.chat.open", "chatgpt.openSidebar"]), []),
    ).toMatchObject({ target: "codex", via: "command", command: "chatgpt.openSidebar" });

    expect(
      resolveAiTarget("auto", new Set(["workbench.action.chat.open"]), []),
    ).toMatchObject({ target: "vscode-chat", via: "command", command: "workbench.action.chat.open" });

    expect(
      resolveAiTarget("auto", new Set(), ["zsh", "claude-cli"]),
    ).toMatchObject({ target: "claude", via: "terminal", terminalName: "claude-cli" });

    expect(
      resolveAiTarget("auto", new Set(), ["zsh"]),
    ).toMatchObject({ target: "clipboard", via: "clipboard" });
  });

  it("respects explicit preference and falls back to terminal then clipboard", () => {
    expect(
      resolveAiTarget("codex", new Set(["workbench.action.chat.open"]), ["codex"]),
    ).toMatchObject({ target: "codex", via: "terminal", terminalName: "codex" });

    expect(
      resolveAiTarget("antigravity", new Set(["workbench.action.chat.open"]), []),
    ).toMatchObject({ target: "antigravity", via: "clipboard" });

    expect(
      resolveAiTarget("clipboard", new Set(["workbench.action.chat.open"]), ["claude"]),
    ).toMatchObject({ target: "clipboard", via: "clipboard" });
  });
});

describe("large prompts", () => {
  it("only spills past the inline limit and points at the saved file", () => {
    expect(needsSpill("x".repeat(MAX_INLINE_PROMPT_CHARS))).toBe(false);
    expect(needsSpill("x".repeat(MAX_INLINE_PROMPT_CHARS + 1))).toBe(true);
    expect(pointerPrompt(".tracedeck/prompts/p.md")).toContain(".tracedeck/prompts/p.md");
  });
});
