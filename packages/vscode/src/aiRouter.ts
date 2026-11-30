import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AI_TARGET_LABELS, descendantCommands, needsSpill, pointerPrompt, resolveAiTarget, terminalRunsAi, type AiTarget, type ResolvedAiTarget } from "./aiRouterCore.js";

export type { AiTarget, ResolvedAiTarget };
export { AI_TARGET_LABELS, resolveAiTarget };

export function getConfiguredAiTarget(): AiTarget {
  const val = vscode.workspace.getConfiguration("tracedeck").get<string>("aiTarget", "auto");
  return (val in AI_TARGET_LABELS ? val : "auto") as AiTarget;
}

export async function resolveCurrentAiTarget(): Promise<ResolvedAiTarget> {
  const cmds = new Set(await vscode.commands.getCommands(true));
  const active = vscode.window.activeTerminal;
  const terminals = [
    ...(active ? [active.name] : []),
    ...vscode.window.terminals.filter((t) => t !== active).map((t) => t.name),
  ];
  return resolveAiTarget(getConfiguredAiTarget(), cmds, terminals);
}

const PROMPT_DIR = path.posix.join(".tracedeck", "prompts");
const PROMPTS_KEPT = 20;

/** Save a long prompt under .tracedeck/prompts/ and return its workspace-relative path. */
function savePromptFile(prompt: string): string | undefined {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) return undefined;
  const dir = path.join(root, PROMPT_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const name = `prompt-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
  fs.writeFileSync(path.join(dir, name), prompt);
  // Names sort by time, so the oldest are first.
  for (const old of fs.readdirSync(dir).sort().slice(0, -PROMPTS_KEPT)) fs.rmSync(path.join(dir, old), { force: true });
  return path.posix.join(PROMPT_DIR, name);
}

/** True when an AI program is running under the terminal's shell. Not checked on Windows (no `ps`), so it answers false there. */
async function terminalHasAi(term: vscode.Terminal, target: ResolvedAiTarget["target"]): Promise<boolean> {
  const pid = await term.processId;
  if (!pid || process.platform === "win32") return false;
  try {
    const { stdout } = await promisify(execFile)("ps", ["-A", "-o", "pid=,ppid=,command="], { maxBuffer: 16 * 1024 * 1024 });
    return terminalRunsAi(target, descendantCommands(stdout, pid));
  } catch {
    return false;
  }
}

export async function dispatchPromptToAi(fullPrompt: string, outPath?: string): Promise<ResolvedAiTarget> {
  const resolved = await resolveCurrentAiTarget();
  let prompt = fullPrompt;
  if (resolved.via !== "clipboard" && needsSpill(fullPrompt)) {
    const rel = savePromptFile(fullPrompt);
    if (rel) {
      prompt = pointerPrompt(rel);
      void vscode.window.setStatusBarMessage(`TraceDeck: prompt too long to paste, saved to ${rel}`, 4000);
    }
  }
  await vscode.env.clipboard.writeText(prompt);

  if (resolved.via === "command" && resolved.command) {
    try {
      if (resolved.command === "workbench.action.chat.open") {
        await vscode.commands.executeCommand(resolved.command, { query: prompt });
        return resolved;
      }
      await vscode.commands.executeCommand(resolved.command);
      vscode.window.showInformationMessage(
        `Prompt copied & opened ${resolved.label}. Paste it there${outPath ? ` (saves to ${outPath})` : ""}.`,
      );
      return resolved;
    } catch (err) {
      // Fall through to terminal/clipboard, but say why the preferred target was skipped.
      vscode.window.showWarningMessage(
        `Could not open ${resolved.label} (${err instanceof Error ? err.message : err}); falling back.`,
      );
    }
  }

  if (resolved.via === "terminal" && resolved.terminalName) {
    const active = vscode.window.activeTerminal;
    const term =
      active && active.name === resolved.terminalName
        ? active
        : vscode.window.terminals.find((t) => t.name === resolved.terminalName);
    // Never type into a shell that has no AI running: the text would execute as commands. And send one line only (a pointer
    // to the saved prompt), never the multi-line prompt itself.
    const rel = term ? savePromptFile(fullPrompt) : undefined;
    if (term && rel && (await terminalHasAi(term, resolved.target))) {
      term.show(true);
      term.sendText(pointerPrompt(rel), false);
      vscode.window.showInformationMessage(`Sent prompt to ${resolved.label} terminal (${resolved.terminalName}). Press Enter there.`);
      return resolved;
    }
    if (term) {
      vscode.window.showWarningMessage(
        `No ${resolved.label} session is running in the "${resolved.terminalName}" terminal, so TraceDeck did not type into it. Prompt copied: start it and paste.`,
      );
      return { ...resolved, via: "clipboard" };
    }
  }

  const targetHint = resolved.target === "clipboard" ? "your AI assistant" : resolved.label;
  vscode.window.showInformationMessage(
    `Prompt copied to clipboard — paste into ${targetHint}${outPath ? ` (writes ${outPath})` : ""}.`,
  );
  return { ...resolved, via: "clipboard" };
}

export async function pickAiTarget(): Promise<AiTarget | undefined> {
  const current = getConfiguredAiTarget();
  const items: Array<vscode.QuickPickItem & { target: AiTarget }> = (Object.keys(AI_TARGET_LABELS) as AiTarget[]).map(
    (target) => ({
      label: AI_TARGET_LABELS[target],
      description: target === current ? "Current" : target,
      target,
    }),
  );
  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Choose which AI assistant TraceDeck sends prompts to",
  });
  if (!picked) return undefined;
  await vscode.workspace
    .getConfiguration("tracedeck")
    .update("aiTarget", picked.target, vscode.ConfigurationTarget.Workspace);
  return picked.target;
}
