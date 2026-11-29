import * as vscode from "vscode";
import path from "node:path";
import { readFileSync, existsSync } from "node:fs";
import {
  indexFile, buildGraph, computeSignals, scoreCriticality, packContext, buildPrompt, buildFollowUpPrompt,
  parseCard, ingestInbox, unitKey, createCardStore,
  type Unit, type Lang, type Graph, type Card, type CardStore,
} from "../../engine/src/index.ts";
import { SKILL_MD, SETUP_PROMPT, AGENT_POINTER_MARKER, AGENT_POINTER_SNIPPET } from "./skill.ts";
import { InspectorController, truncate } from "./inspector.ts";
import { AI_TARGET_LABELS, dispatchPromptToAi, getConfiguredAiTarget, pickAiTarget } from "./aiRouter.ts";
import { FileNode, SidebarController, UnitNode, type ExplorerFilter } from "./sidebar.ts";

const LANG: Record<string, Lang> = {
  typescript: "typescript", typescriptreact: "typescript",
  javascript: "javascript", javascriptreact: "javascript", python: "python",
};
const EXT_LANG: Record<string, Lang> = { ".ts": "typescript", ".tsx": "typescript", ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".py": "python" };
const IGNORE = "**/{node_modules,.git,dist,build,out,.venv,venv,__pycache__,.codeatlas}/**";
const SECRET = /(^|\/)(\.env.*|.*\.(pem|key|p12)|.*secret.*|.*credential.*)$/i;
const CONSENT_KEY = "codeatlas.consent";
const MAX_FILES = 2000;

export function activate(ctx: vscode.ExtensionContext) {
  process.env.CODEATLAS_WASM_DIR = path.join(ctx.extensionPath, "dist", "wasm");
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root) return;
  const dir = path.join(root.fsPath, ".codeatlas");
  const store: CardStore = createCardStore(dir);
  const changed = new vscode.EventEmitter<void>();

  let units: Unit[] = [];
  let graph: Graph = buildGraph([]);
  let indexing: Promise<void> | undefined;
  let trailIds: string[] = [];

  function recordTrail(u: Unit) {
    trailIds = [u.id, ...trailIds.filter((id) => id !== u.id)].slice(0, 20);
    sidebar.trail.refresh();
  }

  async function revealUnit(u: Unit) {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root!, u.path));
    const range = new vscode.Range(u.startLine, 0, u.startLine, 0);
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preserveFocus: true, selection: range });
  }

  let lastPrompt = "";
  const inspector = new InspectorController({
    getGraph: () => graph,
    getCard: (u) => store.get(u),
    onAsk: (id) => void vscode.commands.executeCommand("codeatlas.ask", id),
    onPaste: (id) => void vscode.commands.executeCommand("codeatlas.paste", id),
    onJump: (u) => {
      recordTrail(u);
      void revealUnit(u);
    },
    onFollowUp: async (id, question) => {
      const u = units.find((x) => x.id === id);
      if (!u) return;
      const pack = packContext(u, graph, { maxChars: 12000 });
      const p = buildFollowUpPrompt(u, pack, question, store.get(u)?.card);
      lastPrompt = `${p.system}\n\n${p.user}`;
      await dispatchPromptToAi(lastPrompt);
    },
  });
  ctx.subscriptions.push(inspector);

  const sidebar = new SidebarController({
    getUnits: () => units.filter((u) => u.kind !== "class"),
    getGraph: () => graph,
    getStatus: (u) => {
      const hit = store.get(u);
      if (!hit) return { status: "unexplained" };
      return { status: hit.status === "stale" ? "stale" : "explained", summary: hit.card.summary };
    },
    getTrail: () => trailIds.map((id) => units.find((u) => u.id === id)).filter((u): u is Unit => !!u),
  });

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = "codeatlas.pickAiTarget";
  const updateStatusBar = () => {
    const label = AI_TARGET_LABELS[getConfiguredAiTarget()];
    statusBar.text = `$(sparkle) CodeAtlas: ${label}`;
    statusBar.tooltip = "Click to choose which AI assistant CodeAtlas sends prompts to";
    statusBar.show();
  };
  updateStatusBar();

  ctx.subscriptions.push(
    statusBar,
    vscode.window.registerTreeDataProvider("codeatlas.startHere", sidebar.startHere),
    vscode.window.registerTreeDataProvider("codeatlas.explorer", sidebar.explorer),
    vscode.window.registerTreeDataProvider("codeatlas.trail", sidebar.trail),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("codeatlas.aiTarget")) {
        updateStatusBar();
        sidebar.startHere.refresh();
        inspector.refresh();
      }
    }),
  );

  const notifyChange = () => {
    changed.fire();
    inspector.refresh();
    sidebar.refresh();
  };

  const consented = () => ctx.workspaceState.get<boolean>(CONSENT_KEY) === true;

  async function reindex() {
    const files = (await vscode.workspace.findFiles("**/*.{ts,tsx,js,jsx,mjs,py}", IGNORE, MAX_FILES))
      .filter((u) => !SECRET.test(u.fsPath));
    const all: Unit[] = [];
    for (const f of files) {
      const lang = EXT_LANG[path.extname(f.fsPath)];
      if (!lang) continue;
      try {
        const source = readFileSync(f.fsPath, "utf8");
        all.push(...(await indexFile({ path: path.relative(root!.fsPath, f.fsPath), source, lang })));
      } catch { /* skip unreadable or unparsable file */ }
    }
    units = all;
    graph = buildGraph(all);
    notifyChange();
  }
  const ensureIndex = () => (indexing ??= reindex());

  const unitAt = (doc: vscode.TextDocument, line: number) => {
    const rel = path.relative(root.fsPath, doc.uri.fsPath);
    return units.find((u) => u.id.startsWith(rel + "#") && u.startLine === line && u.kind !== "class");
  };

  async function enable(): Promise<boolean> {
    if (consented()) return true;
    const pick = await vscode.window.showInformationMessage(
      "CodeAtlas reads your source to build prompts. Nothing is sent anywhere by this extension: you choose which AI receives each prompt. Cards are stored in .codeatlas/ (add it to .gitignore). Secrets files (.env, keys) are skipped.",
      { modal: true }, "Enable for this workspace");
    if (!pick) return false;
    await ctx.workspaceState.update(CONSENT_KEY, true);
    void ensureIndex();
    return true;
  }

  function promptFor(unit: Unit) {
    const pack = packContext(unit, graph, { maxChars: 12000 });
    const outPath = path.posix.join(".codeatlas", "inbox", unitKey(unit.id) + ".json");
    return { ...buildPrompt(unit, pack, { outPath }), outPath };
  }

  async function pickUnit(arg?: string | UnitNode): Promise<Unit | undefined> {
    await ensureIndex();
    if (arg instanceof UnitNode) return arg.unit;
    if (typeof arg === "string") return units.find((u) => u.id === arg);
    const ed = vscode.window.activeTextEditor;
    if (!ed) return undefined;
    const line = ed.selection.active.line;
    const rel = path.relative(root!.fsPath, ed.document.uri.fsPath);
    return units
      .filter((u) => u.id.startsWith(rel + "#") && u.kind !== "class" && u.startLine <= line && line <= u.endLine)
      .sort((a, b) => b.startLine - a.startLine)[0];
  }

  ctx.subscriptions.push(
    vscode.commands.registerCommand("codeatlas.enable", enable),

    vscode.commands.registerCommand("codeatlas.inspect", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("CodeAtlas: put the cursor inside a function.");
      recordTrail(unit);
      void revealUnit(unit);
      inspector.open(unit.id);
    }),

    vscode.commands.registerCommand("codeatlas.ask", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("CodeAtlas: put the cursor inside a function.");
      const p = promptFor(unit);
      lastPrompt = `${p.system}\n\n${p.user}`;
      await dispatchPromptToAi(lastPrompt, p.outPath);
    }),

    vscode.commands.registerCommand("codeatlas.explainFile", async (node?: FileNode) => {
      if (!(await enable())) return;
      await ensureIndex();
      const targetPath =
        node instanceof FileNode
          ? node.group.path
          : vscode.window.activeTextEditor
            ? path.relative(root.fsPath, vscode.window.activeTextEditor.document.uri.fsPath)
            : undefined;
      if (!targetPath) return;
      const pending = units.filter((u) => u.path === targetPath && u.kind !== "class" && store.get(u)?.status !== "fresh");
      if (pending.length === 0) {
        return void vscode.window.showInformationMessage(`CodeAtlas: all functions in ${path.basename(targetPath)} already have fresh cards.`);
      }
      const blocks = pending.map((u) => {
        const p = promptFor(u);
        return `### ${u.id} -> ${p.outPath}\n${p.user}`;
      });
      lastPrompt = `${promptFor(pending[0]).system}\n\nExplain each of these ${pending.length} functions in ${targetPath}, writing one JSON card per path:\n\n${blocks.join("\n\n---\n\n")}`;
      await dispatchPromptToAi(lastPrompt);
    }),

    vscode.commands.registerCommand("codeatlas.openChat", async () => {
      if (!lastPrompt) return void vscode.window.showWarningMessage("CodeAtlas: run Ask AI first.");
      await dispatchPromptToAi(lastPrompt);
    }),

    vscode.commands.registerCommand("codeatlas.pickAiTarget", async () => {
      await pickAiTarget();
    }),

    vscode.commands.registerCommand("codeatlas.filterExplorer", async () => {
      const current = sidebar.explorer.getFilter();
      const items: Array<vscode.QuickPickItem & { filter: ExplorerFilter }> = [
        { label: "All units", description: current === "all" ? "Current" : undefined, filter: "all" },
        { label: "Explained", description: current === "explained" ? "Current" : undefined, filter: "explained" },
        { label: "Stale (code changed)", description: current === "stale" ? "Current" : undefined, filter: "stale" },
        { label: "Unexplained", description: current === "unexplained" ? "Current" : undefined, filter: "unexplained" },
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: "Filter Codebase Explorer" });
      if (pick) sidebar.explorer.setFilter(pick.filter);
    }),

    vscode.commands.registerCommand("codeatlas.refreshSidebar", async () => {
      if (!(await enable())) return;
      indexing = reindex();
      await indexing;
    }),

    vscode.commands.registerCommand("codeatlas.paste", async (arg?: string) => {
      const unit = await pickUnit(typeof arg === "string" ? arg : undefined);
      if (!unit) return void vscode.window.showWarningMessage("CodeAtlas: put the cursor inside a function.");
      let raw = await vscode.env.clipboard.readText();
      let parsed = parseCard(raw);
      if (!parsed.ok) {
        raw = (await vscode.window.showInputBox({ prompt: `Clipboard is not a valid card (${parsed.error}). Paste the JSON here`, ignoreFocusOut: true })) ?? "";
        parsed = parseCard(raw);
      }
      if (!parsed.ok) return void vscode.window.showErrorMessage(`CodeAtlas: invalid card: ${parsed.error}`);
      const known = new Set(units.map((u) => u.id));
      store.put(unit, { ...parsed.card, relations: parsed.card.relations.filter((r) => known.has(r.unit)) }, { model: "pasted" });
      notifyChange();
      void vscode.window.showInformationMessage(`CodeAtlas: saved card for ${unit.name}.`);
    }),

    vscode.commands.registerCommand("codeatlas.installSkill", async () => {
      const enc = new TextEncoder();
      for (const base of [".claude/skills/codeatlas", ".agents/skills/codeatlas"]) {
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(root, base, "SKILL.md"), enc.encode(SKILL_MD));
      }
      const mdTargets = ["AGENTS.md", "CLAUDE.md"].filter((f) => existsSync(path.join(root.fsPath, f)));
      if (mdTargets.length) {
        const choice = await vscode.window.showInformationMessage(
          `CodeAtlas skill added. Also add a 2-line pointer to ${mdTargets.join(" & ")}?`,
          "Yes, add pointer",
          "No thanks",
        );
        if (choice === "Yes, add pointer") {
          for (const f of mdTargets) {
            const full = path.join(root.fsPath, f);
            const cur = readFileSync(full, "utf8");
            if (!cur.includes(AGENT_POINTER_MARKER)) {
              await vscode.workspace.fs.writeFile(
                vscode.Uri.joinPath(root, f),
                enc.encode(`${cur.trimEnd()}\n\n${AGENT_POINTER_SNIPPET}\n`),
              );
            }
          }
        }
      } else {
        void vscode.window.showInformationMessage("CodeAtlas skill added to .claude/skills and .agents/skills in this project.");
      }
    }),

    vscode.commands.registerCommand("codeatlas.copySetupPrompt", async () => {
      await vscode.env.clipboard.writeText(SETUP_PROMPT);
      void vscode.window.showInformationMessage("Setup prompt copied. Paste it into your AI chat.");
    }),

    vscode.languages.registerCodeLensProvider(Object.keys(LANG).map((language) => ({ language })), {
      onDidChangeCodeLenses: changed.event,
      async provideCodeLenses(doc) {
        if (!consented()) {
          const r = new vscode.Range(0, 0, 0, 0);
          return [new vscode.CodeLens(r, { title: "✨ CodeAtlas: enable for this workspace", command: "codeatlas.enable" })];
        }
        await ensureIndex();
        const rel = path.relative(root.fsPath, doc.uri.fsPath);
        return units.filter((u) => u.id.startsWith(rel + "#") && u.kind !== "class").flatMap((u) => {
          const range = new vscode.Range(u.startLine, 0, u.startLine, 0);
          const hit = store.get(u);
          const crit = scoreCriticality(computeSignals(u, graph));
          const dot = crit.level === "HIGH" ? "🔴" : crit.level === "MEDIUM" ? "🟡" : "🟢";
          const callers = graph.callersOf(u.id).length;
          if (hit) {
            const short = truncate(hit.card.summary, 52);
            return [
              new vscode.CodeLens(range, {
                title: `${dot} ${crit.level} · ${short} · ${callers} callers${hit.status === "stale" ? " · ⚠ stale" : ""}`,
                command: "codeatlas.inspect",
                arguments: [u.id],
              }),
            ];
          }
          return [
            new vscode.CodeLens(range, { title: `✨ Ask my AI · ${dot} ${crit.level} · ${callers} callers`, command: "codeatlas.ask", arguments: [u.id] }),
            new vscode.CodeLens(range, { title: `🔍 Graph`, command: "codeatlas.inspect", arguments: [u.id] }),
          ];
        });
      },
    }),

    vscode.languages.registerHoverProvider(Object.keys(LANG).map((language) => ({ language })), {
      provideHover(doc, pos) {
        const u = unitAt(doc, pos.line);
        const hit = u && store.get(u);
        if (!u || !hit) return undefined;
        return new vscode.Hover(card(u, hit.card, hit.status === "stale", graph));
      },
    }),
  );

  // AI-written cards land in .codeatlas/inbox
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, ".codeatlas/inbox/*.json"));
  const ingest = async () => {
    if (!consented()) return;
    await ensureIndex();
    const res = ingestInbox({ dir, units, store });
    if (res.accepted.length) notifyChange();
    if (res.rejected.length) void vscode.window.showWarningMessage(`CodeAtlas: ${res.rejected.length} card(s) rejected, see .codeatlas/rejected (${res.rejected[0]!.error}).`);
  };
  watcher.onDidCreate(ingest); watcher.onDidChange(ingest);
  ctx.subscriptions.push(watcher);

  ctx.subscriptions.push(vscode.workspace.onDidSaveTextDocument((d) => {
    if (consented() && EXT_LANG[path.extname(d.uri.fsPath)]) { indexing = reindex(); }
  }));

  if (consented()) void ensureIndex();
}

function card(u: Unit, c: Card, stale: boolean, graph: Graph): vscode.MarkdownString {
  const crit = scoreCriticality(computeSignals(u, graph));
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = true;
  const openArg = encodeURIComponent(JSON.stringify([u.id]));
  md.appendMarkdown(`[Open Inspector & Graph](command:codeatlas.inspect?${openArg})\n\n`);
  md.appendMarkdown(`**${c.summary}**${stale ? "  \n⚠ _code changed since this was written_" : ""}\n\n`);
  md.appendMarkdown(`**Criticality:** ${crit.level} (${crit.score}) — ${c.criticalityReason}\n\n`);
  md.appendMarkdown(`**Purpose:** ${c.purpose}\n\n**Problem solved:** ${c.problemSolved}\n\n`);
  if (c.sideEffects.length) md.appendMarkdown(`**Side effects:** ${c.sideEffects.join("; ")}\n\n`);
  if (c.relations.length) md.appendMarkdown(`**Relations:**\n${c.relations.map((r) => `- ${r.role === "calls" ? "calls" : "called by"} \`${r.unit}\`: ${r.note}`).join("\n")}\n\n`);
  if (c.gotchas.length) md.appendMarkdown(`**Gotchas:**\n${c.gotchas.map((g) => `- ${g}`).join("\n")}\n\n`);
  md.appendMarkdown(`_confidence ${Math.round(c.confidence * 100)}%_`);
  return md;
}

export function deactivate() {}
