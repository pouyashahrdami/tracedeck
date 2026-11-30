import { describe, expect, it } from "vitest";
import { descendantCommands, terminalRunsAi, MAX_INLINE_PROMPT_CHARS, needsSpill, pointerPrompt, resolveAiTarget } from "../src/aiRouterCore.js";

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

describe("terminal safety", () => {
  const ps = [
    "  100     1 /sbin/launchd",
    "  200   100 /bin/zsh -l",          // an idle shell: the terminal's own process
    "  300   100 /bin/zsh -l",          // another terminal, running claude
    "  301   300 /Users/me/.local/bin/claude --resume",
    "  302   301 node /x/mcp.js",
    "  400   100 /bin/zsh -l",          // a terminal running vim
    "  401   400 vim notes.md",
  ].join("\n");

  it("lists only what runs below the terminal's shell", () => {
    expect(descendantCommands(ps, 200)).toEqual([]);
    expect(descendantCommands(ps, 300)).toEqual(["/Users/me/.local/bin/claude --resume", "node /x/mcp.js"]);
  });

  it("types only into a terminal that is really running the chosen AI", () => {
    expect(terminalRunsAi("claude", descendantCommands(ps, 200))).toBe(false); // idle shell, even if the tab is named "claude"
    expect(terminalRunsAi("claude", descendantCommands(ps, 300))).toBe(true);
    expect(terminalRunsAi("codex", descendantCommands(ps, 300))).toBe(false);
    expect(terminalRunsAi("claude", descendantCommands(ps, 400))).toBe(false); // something else is running
    expect(terminalRunsAi("terminal", descendantCommands(ps, 400))).toBe(true); // generic target: any running program
    expect(terminalRunsAi("terminal", descendantCommands(ps, 200))).toBe(false);
  });
});
