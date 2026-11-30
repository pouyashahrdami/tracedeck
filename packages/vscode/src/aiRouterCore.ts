export type AiTarget =
  | "auto"
  | "vscode-chat"
  | "claude"
  | "codex"
  | "antigravity"
  | "cursor"
  | "terminal"
  | "clipboard";

export type ConcreteAiTarget = Exclude<AiTarget, "auto">;

export interface ResolvedAiTarget {
  target: ConcreteAiTarget;
  via: "command" | "terminal" | "clipboard";
  command?: string;
  terminalName?: string;
  label: string;
}

export const AI_TARGET_LABELS: Record<AiTarget, string> = {
  auto: "Auto-detect",
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  "vscode-chat": "VS Code Chat",
  terminal: "Active Terminal",
  clipboard: "Clipboard Only",
};

const TARGET_COMMANDS: Partial<Record<ConcreteAiTarget, string[]>> = {
  claude: ["claude-vscode.editor.open", "claude-vscode.sidebar.open", "claudeCode.open"],
  codex: ["chatgpt.openSidebar", "codex.openChat", "openai.chatgpt.open"],
  antigravity: ["antigravity.openChat", "antigravity.chat.open", "gemini.chat.open"],
  cursor: ["aichat.newchataction", "composer.startComposerPrompt"],
  "vscode-chat": ["workbench.action.chat.open"],
};

const TERMINAL_KEYWORDS: Partial<Record<ConcreteAiTarget, string[]>> = {
  claude: ["claude"],
  codex: ["codex"],
  antigravity: ["antigravity", "agy"],
};

const AUTO_ORDER: ConcreteAiTarget[] = ["claude", "codex", "antigravity", "cursor", "vscode-chat"];

function findCommand(target: ConcreteAiTarget, availableCommands: ReadonlySet<string>): string | undefined {
  return TARGET_COMMANDS[target]?.find((cmd) => availableCommands.has(cmd));
}

function findTerminal(target: ConcreteAiTarget, activeTerminals: readonly string[]): string | undefined {
  if (target === "terminal") return activeTerminals[0];
  const keywords = TERMINAL_KEYWORDS[target];
  if (!keywords) return undefined;
  return activeTerminals.find((name) => {
    const lower = name.toLowerCase();
    return keywords.some((kw) => lower.includes(kw));
  });
}

export function resolveAiTarget(
  preferred: AiTarget,
  availableCommands: ReadonlySet<string>,
  activeTerminals: readonly string[],
): ResolvedAiTarget {
  if (preferred === "clipboard") {
    return { target: "clipboard", via: "clipboard", label: AI_TARGET_LABELS.clipboard };
  }

  if (preferred !== "auto") {
    const command = findCommand(preferred, availableCommands);
    if (command) {
      return { target: preferred, via: "command", command, label: AI_TARGET_LABELS[preferred] };
    }
    const terminalName = findTerminal(preferred, activeTerminals);
    if (terminalName) {
      return { target: preferred, via: "terminal", terminalName, label: AI_TARGET_LABELS[preferred] };
    }
    return { target: preferred, via: "clipboard", label: AI_TARGET_LABELS[preferred] };
  }

  for (const candidate of AUTO_ORDER) {
    const command = findCommand(candidate, availableCommands);
    if (command) {
      return { target: candidate, via: "command", command, label: AI_TARGET_LABELS[candidate] };
    }
  }
  for (const candidate of ["claude", "codex", "antigravity"] as const) {
    const terminalName = findTerminal(candidate, activeTerminals);
    if (terminalName) {
      return { target: candidate, via: "terminal", terminalName, label: AI_TARGET_LABELS[candidate] };
    }
  }
  return { target: "clipboard", via: "clipboard", label: AI_TARGET_LABELS.clipboard };
}

/** Chat boxes and terminals choke on big pastes; past this size the prompt goes to a file and only a pointer is sent. */
export const MAX_INLINE_PROMPT_CHARS = 6000;

export const needsSpill = (prompt: string): boolean => prompt.length > MAX_INLINE_PROMPT_CHARS;

export function pointerPrompt(relPath: string): string {
  return `TraceDeck request. The full instructions are too long to paste, so they are in ${relPath}. Read that file and carry them out exactly. Write any JSON cards to the paths it names. Do not edit source files.`;
}
