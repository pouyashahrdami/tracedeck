import * as vscode from "vscode";
import { AI_TARGET_LABELS, resolveAiTarget, type AiTarget, type ResolvedAiTarget } from "./aiRouterCore.js";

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

export async function dispatchPromptToAi(prompt: string, outPath?: string): Promise<ResolvedAiTarget> {
  await vscode.env.clipboard.writeText(prompt);
  const resolved = await resolveCurrentAiTarget();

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
    if (term) {
      term.show(true);
      term.sendText(prompt, false);
      vscode.window.showInformationMessage(`Sent prompt to ${resolved.label} terminal (${resolved.terminalName}).`);
      return resolved;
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
