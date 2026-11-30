import * as vscode from "vscode";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import {
  indexFile, buildGraph, rankHubs, computeSignals, scoreCriticality, packContext, buildPrompt, buildFollowUpPrompt,
  parseCard, ingestInbox, unitKey, createCardStore, blastRadius, formatBlastMarkdown, buildTourMarkdown, parseDiffRanges, buildReviewMarkdown,
  createFolderStore, ingestFolderInbox, buildFolderPrompt,
  type Unit, type Lang, type Graph, type Card, type CardStore, type FolderStore,
} from "../../engine/src/index.ts";
import { SKILL_MD, SETUP_PROMPT, AGENT_POINTER_MARKER, AGENT_POINTER_SNIPPET } from "./skill.ts";
import { InspectorController, truncate } from "./inspector.ts";
import { AI_TARGET_LABELS, dispatchPromptToAi, getConfiguredAiTarget, pickAiTarget } from "./aiRouter.ts";
import { ExplorerProvider, FileNode, FolderNode, UnitNode, type ExplorerFilter } from "./sidebar.ts";
import { findUnitAtCursor } from "./sidebarCore.ts";
import { SidebarHudProvider } from "./sidebarHud.ts";

const LANG: Record<string, Lang> = {
  typescript: "typescript", typescriptreact: "tsx",
  javascript: "javascript", javascriptreact: "javascript", python: "python", sql: "sql",
};
const EXT_LANG: Record<string, Lang> = {
  ".ts": "typescript", ".mts": "typescript", ".cts": "typescript", ".tsx": "tsx",
  ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".py": "python", ".sql": "sql",
};
const IGNORE = "**/{node_modules,.git,dist,build,out,.next,coverage,target,vendor,.venv,venv,__pycache__,.tracedeck}/**";
const GENERATED = /\.(d\.ts|min\.js)$/;
const SECRET = /(^|\/)(\.env.*|.*\.(pem|key|p12)|.*secret.*|.*credential.*)$/i;
const git = promisify(execFile);
const CONSENT_KEY = "tracedeck.consent";
const MAX_FILES = 2000;
const MAX_FILE_BYTES = 500_000; // minified bundles and dumps are slow to parse and useless as cards

export function activate(ctx: vscode.ExtensionContext) {
  process.env.TRACEDECK_WASM_DIR = path.join(ctx.extensionPath, "dist", "wasm");
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root) return;
  const dir = path.join(root.fsPath, ".tracedeck");
  const log = vscode.window.createOutputChannel("TraceDeck");
  ctx.subscriptions.push(log);
  const warnOnce = new Set<string>();
  const warn = (msg: string) => {
    log.appendLine(msg);
    if (warnOnce.has(msg)) return;
    warnOnce.add(msg);
    void vscode.window.showWarningMessage(`TraceDeck: ${msg}`, "Show log").then((c) => c && log.show());
  };
  const store: CardStore = createCardStore(dir, (backup, err) =>
    warn(`cards.json was unreadable and was moved to ${path.basename(backup)} (${err instanceof Error ? err.message : err}). Cards start empty.`));
  const folderStore: FolderStore = createFolderStore(dir);
  const changed = new vscode.EventEmitter<void>();

  let units: Unit[] = [];
  let graph: Graph = buildGraph([]);
  let indexing: Promise<void> | undefined;
  let trailIds: string[] = [];

  function recordTrail(u: Unit) {
    trailIds = [u.id, ...trailIds.filter((id) => id !== u.id)].slice(0, 20);
    hud.refresh();
  }

  async function revealUnit(u: Unit) {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root!, u.path));
    const range = new vscode.Range(u.startLine, 0, u.startLine, 0);
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preserveFocus: true, selection: range });
  }

  function jumpToUnit(u: Unit) {
    recordTrail(u);
    void revealUnit(u);
  }

  let lastPrompt = "";
  const inspector = new InspectorController({
    getGraph: () => graph,
    getCard: (u) => store.get(u),
    onAsk: (id) => void vscode.commands.executeCommand("tracedeck.ask", id),
    onPaste: (id) => void vscode.commands.executeCommand("tracedeck.paste", id),
    onJump: jumpToUnit,
    onExplainMissing: async (unitIds) => {
      const pending = unitIds
        .map((id) => units.find((x) => x.id === id))
        .filter((u): u is Unit => !!u);
      if (pending.length > 0) {
        await dispatchBatchPrompt(pending, `Explain each of these ${pending.length} functions in the execution flow, writing one JSON card per path:`);
      }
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

  const consented = () => ctx.workspaceState.get<boolean>(CONSENT_KEY) === true;

  const getUnitStatus = (u: Unit) => {
    const hit = store.get(u);
    if (!hit) return { status: "unexplained" as const };
    return { status: hit.status === "stale" ? ("stale" as const) : ("explained" as const), summary: hit.card.summary };
  };

  const nonClassUnits = () => units.filter((u) => u.kind !== "class");

  const getFolderStatus = (folderPath: string) => {
    const hit = folderStore.get(folderPath, units);
    return hit ? { role: hit.card.role, stale: hit.status === "stale" } : undefined;
  };

  const explorer = new ExplorerProvider({
    getUnits: nonClassUnits,
    getStatus: getUnitStatus,
    getFolderStatus,
  });

  const applyFilter = (f: ExplorerFilter) => {
    explorer.setFilter(f);
    hud.refresh();
  };

  const getActiveContext = () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return {};
    const rel = path.relative(root.fsPath, ed.document.uri.fsPath);
    const unit = findUnitAtCursor(units, rel, ed.selection.active.line);
    return { filePath: rel, unit };
  };

  const hud = new SidebarHudProvider({
    isConsented: consented,
    getUnits: nonClassUnits,
    getGraph: () => graph,
    getCard: (u) => store.get(u),
    getFolderCard: (folderPath) => {
      const hit = folderStore.get(folderPath, units);
      return hit ? { role: hit.card.role, status: hit.status } : undefined;
    },
    getStatus: getUnitStatus,
    getTrail: () => trailIds.map((id) => units.find((u) => u.id === id)).filter((u): u is Unit => !!u),
    getFilter: () => explorer.getFilter(),
    getActiveContext,
    onEnable: () => void vscode.commands.executeCommand("tracedeck.enable"),
    onInstallSkill: () => void vscode.commands.executeCommand("tracedeck.installSkill"),
    onPickAiTarget: () => void vscode.commands.executeCommand("tracedeck.pickAiTarget"),
    onSetFilter: applyFilter,
    onAsk: (id) => void vscode.commands.executeCommand("tracedeck.ask", id),
    onInspect: (id) => void vscode.commands.executeCommand("tracedeck.inspect", id),
    onTraceFlow: (id) => {
      if (!consented()) return;
      trailIds = [id, ...trailIds.filter((x) => x !== id)].slice(0, 12);
      inspector.open(id, true, "flow");
      hud.refresh();
    },
    onJump: jumpToUnit,
    onExplainFile: (filePath) => void vscode.commands.executeCommand("tracedeck.explainFile", filePath),
    onExplainFolder: (folderPath) => void vscode.commands.executeCommand("tracedeck.explainFolder", folderPath),
    onExplainTopHubs: () => void vscode.commands.executeCommand("tracedeck.explainTopHubs"),
  });

  const explorerView = vscode.window.createTreeView("tracedeck.explorer", { treeDataProvider: explorer });
  explorer.attachView(explorerView);

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = "tracedeck.search";
  let indexState: "off" | "indexing" | "ready" | "failed" = "off";
  const updateStatusBar = () => {
    const label = AI_TARGET_LABELS[getConfiguredAiTarget()];
    statusBar.text = {
      off: "$(sparkle) TraceDeck",
      indexing: "$(sync~spin) TraceDeck: indexing",
      ready: `$(sparkle) TraceDeck: ${units.length} functions`,
      failed: "$(warning) TraceDeck: index errors",
    }[indexState];
    statusBar.backgroundColor = indexState === "failed" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    statusBar.tooltip = `Click to search functions. AI target: ${label} (change with "TraceDeck: Select AI Target")`;
    statusBar.show();
  };
  updateStatusBar();

  let cursorTimer: ReturnType<typeof setTimeout> | undefined;
  let lastActiveKey = "";
  const scheduleHudRefresh = () => {
    if (!vscode.workspace.getConfiguration("tracedeck").get<boolean>("followCursor", true)) return;
    if (cursorTimer) clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => {
      const active = getActiveContext();
      const nextKey = `${active.filePath ?? ""}|${active.unit?.id ?? ""}`;
      if (nextKey === lastActiveKey) return;
      lastActiveKey = nextKey;
      hud.refresh();
    }, 120);
  };

  ctx.subscriptions.push(
    statusBar,
    explorerView,
    { dispose: () => { if (cursorTimer) clearTimeout(cursorTimer); } },
    vscode.window.registerWebviewViewProvider("tracedeck.hud", hud),
    vscode.window.onDidChangeActiveTextEditor(scheduleHudRefresh),
    vscode.window.onDidChangeTextEditorSelection(scheduleHudRefresh),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("tracedeck.aiTarget")) {
        updateStatusBar();
        hud.refresh();
        inspector.refresh();
      }
    }),
  );

  const notifyChange = () => {
    changed.fire();
    inspector.refresh();
    explorer.refresh();
    hud.refresh();
  };

  let reindexGen = 0;
  async function reindex() {
    const gen = ++reindexGen;
    indexState = "indexing";
    updateStatusBar();
    const found = await vscode.workspace.findFiles("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,py,sql}", IGNORE, MAX_FILES);
    if (found.length >= MAX_FILES) warn(`indexed only the first ${MAX_FILES} files; the rest are not covered.`);
    const files = found.filter((u) => !SECRET.test(u.fsPath) && !GENERATED.test(u.fsPath));
    const all: Unit[] = [];
    const failed: string[] = [];
    for (const f of files) {
      const lang = EXT_LANG[path.extname(f.fsPath)];
      if (!lang) continue;
      const rel = path.relative(root!.fsPath, f.fsPath);
      try {
        if (statSync(f.fsPath).size > MAX_FILE_BYTES) {
          log.appendLine(`skipped (over ${MAX_FILE_BYTES / 1000} KB): ${rel}`);
          continue;
        }
        all.push(...(await indexFile({ path: rel, source: readFileSync(f.fsPath, "utf8"), lang })));
      } catch (err) {
        failed.push(rel);
        log.appendLine(`index failed: ${rel}: ${err instanceof Error ? err.message : err}`);
      }
    }
    if (gen !== reindexGen) return; // a newer run started; its result wins
    units = all;
    graph = buildGraph(all);
    notifyChange();
    indexState = failed.length ? "failed" : "ready";
    updateStatusBar();
    if (failed.length) warn(`${failed.length} file(s) could not be indexed (first: ${failed[0]}).`);
  }
  const ensureIndex = () => (indexing ??= reindex());

  const unitAt = (doc: vscode.TextDocument, line: number) => {
    const rel = path.relative(root.fsPath, doc.uri.fsPath);
    return units.find((u) => u.id.startsWith(rel + "#") && u.startLine === line && u.kind !== "class");
  };

  async function enable(): Promise<boolean> {
    if (consented()) return true;
    const pick = await vscode.window.showInformationMessage(
      "TraceDeck reads your source to build prompts. Nothing is sent anywhere by this extension: you choose which AI receives each prompt. Cards are stored in .tracedeck/ (add it to .gitignore). Secrets files (.env, keys) are skipped.",
      { modal: true }, "Enable for this workspace");
    if (!pick) return false;
    await ctx.workspaceState.update(CONSENT_KEY, true);
    hud.refresh();
    void ensureIndex();
    return true;
  }

  function promptFor(unit: Unit) {
    const pack = packContext(unit, graph, { maxChars: 12000 });
    const outPath = path.posix.join(".tracedeck", "inbox", unitKey(unit.id) + ".json");
    return { ...buildPrompt(unit, pack, { outPath }), outPath };
  }

  async function dispatchBatchPrompt(pending: Unit[], heading: string) {
    if (pending.length === 0) return;
    const blocks = pending.map((u) => {
      const p = promptFor(u);
      return `### ${u.id} -> ${p.outPath}\n${p.user}`;
    });
    lastPrompt = `${promptFor(pending[0]!).system}\n\n${heading}\n\n${blocks.join("\n\n---\n\n")}`;
    await dispatchPromptToAi(lastPrompt);
  }

  async function openMarkdown(content: string) {
    const doc = await vscode.workspace.openTextDocument({ language: "markdown", content });
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: false });
  }

  async function pickUnit(arg?: string | UnitNode): Promise<Unit | undefined> {
    await ensureIndex();
    if (arg instanceof UnitNode) return arg.unit;
    if (typeof arg === "string") return units.find((u) => u.id === arg);
    const ed = vscode.window.activeTextEditor;
    if (!ed) return undefined;
    const rel = path.relative(root!.fsPath, ed.document.uri.fsPath);
    return findUnitAtCursor(units, rel, ed.selection.active.line);
  }

  ctx.subscriptions.push(
    vscode.commands.registerCommand("tracedeck.enable", enable),

    vscode.commands.registerCommand("tracedeck.inspect", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("TraceDeck: put the cursor inside a function.");
      recordTrail(unit);
      void revealUnit(unit);
      inspector.open(unit.id);
    }),

    vscode.commands.registerCommand("tracedeck.ask", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("TraceDeck: put the cursor inside a function.");
      const p = promptFor(unit);
      lastPrompt = `${p.system}\n\n${p.user}`;
      await dispatchPromptToAi(lastPrompt, p.outPath);
    }),

    vscode.commands.registerCommand("tracedeck.explainFile", async (node?: FileNode | string) => {
      if (!(await enable())) return;
      await ensureIndex();
      const targetPath =
        node instanceof FileNode
          ? node.group.path
          : typeof node === "string"
            ? node
            : vscode.window.activeTextEditor
              ? path.relative(root.fsPath, vscode.window.activeTextEditor.document.uri.fsPath)
              : undefined;
      if (!targetPath) return;
      const pending = units.filter((u) => u.path === targetPath && u.kind !== "class" && store.get(u)?.status !== "fresh");
      if (pending.length === 0) {
        return void vscode.window.showInformationMessage(`TraceDeck: all functions in ${path.basename(targetPath)} already have fresh cards.`);
      }
      await dispatchBatchPrompt(pending, `Explain each of these ${pending.length} functions in ${targetPath}, writing one JSON card per path:`);
    }),

    vscode.commands.registerCommand("tracedeck.explainFolder", async (node?: FolderNode | string) => {
      if (!(await enable())) return;
      await ensureIndex();
      const targetFolder =
        node instanceof FolderNode
          ? node.folder.path
          : typeof node === "string"
            ? node
            : vscode.window.activeTextEditor
              ? path.posix.dirname(path.relative(root.fsPath, vscode.window.activeTextEditor.document.uri.fsPath).replace(/\\/g, "/"))
              : undefined;
      if (!targetFolder || targetFolder === ".") return;
      const summaries = new Map<string, string>();
      for (const u of units) {
        const hit = store.get(u);
        if (hit) summaries.set(u.id, hit.card.summary);
      }
      const { prompt } = buildFolderPrompt(targetFolder, units, graph, summaries);
      mkdirSync(path.join(dir, "inbox"), { recursive: true });
      lastPrompt = prompt;
      await dispatchPromptToAi(prompt);
    }),

    vscode.commands.registerCommand("tracedeck.explainTopHubs", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      const pending = rankHubs(graph, 12)
        .map((h) => h.unit)
        .filter((u) => store.get(u)?.status !== "fresh")
        .slice(0, 5);
      if (pending.length === 0) {
        return void vscode.window.showInformationMessage("TraceDeck: all top hubs already have fresh cards.");
      }
      await dispatchBatchPrompt(pending, `Explain each of these ${pending.length} architectural hub functions, writing one JSON card per path:`);
    }),

    vscode.commands.registerCommand("tracedeck.search", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      const items = nonClassUnits().map((u) => ({ label: u.qualifiedName, description: `${u.path}:${u.startLine + 1}`, unit: u }));
      if (items.length === 0) return void vscode.window.showInformationMessage("TraceDeck: no indexed functions yet.");
      const pick = await vscode.window.showQuickPick(items, { placeHolder: "Search functions by name or path", matchOnDescription: true });
      if (pick) jumpToUnit(pick.unit);
    }),

    vscode.commands.registerCommand("tracedeck.blastRadius", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("TraceDeck: put the cursor inside a function.");
      const r = blastRadius(unit.id, graph);
      if (r) await openMarkdown(formatBlastMarkdown(r));
    }),

    vscode.commands.registerCommand("tracedeck.reviewChanges", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      let diff: string;
      try {
        diff = (await git("git", ["diff", "-U0", "--relative", "--no-color", "--no-ext-diff", "HEAD"], { cwd: root.fsPath, maxBuffer: 32 * 1024 * 1024 })).stdout;
      } catch (err) {
        return void vscode.window.showErrorMessage(`TraceDeck: git diff failed (${err instanceof Error ? err.message : err}).`);
      }
      if (!diff.trim()) return void vscode.window.showInformationMessage("TraceDeck: no uncommitted changes against HEAD.");
      await openMarkdown(buildReviewMarkdown(units, graph, parseDiffRanges(diff)));
    }),

    vscode.commands.registerCommand("tracedeck.tour", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      await openMarkdown(buildTourMarkdown(graph, units, (u) => store.get(u)?.card.summary));
    }),

    vscode.commands.registerCommand("tracedeck.openChat", async () => {
      if (!lastPrompt) return void vscode.window.showWarningMessage("TraceDeck: run Ask AI first.");
      await dispatchPromptToAi(lastPrompt);
    }),

    vscode.commands.registerCommand("tracedeck.pickAiTarget", async () => {
      await pickAiTarget();
    }),

    vscode.commands.registerCommand("tracedeck.filterExplorer", async () => {
      const current = explorer.getFilter();
      const items: Array<vscode.QuickPickItem & { filter: ExplorerFilter }> = [
        { label: "All units", description: current === "all" ? "Current" : undefined, filter: "all" },
        { label: "Explained", description: current === "explained" ? "Current" : undefined, filter: "explained" },
        { label: "Stale (code changed)", description: current === "stale" ? "Current" : undefined, filter: "stale" },
        { label: "Unexplained", description: current === "unexplained" ? "Current" : undefined, filter: "unexplained" },
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: "Filter Codebase Explorer" });
      if (pick) applyFilter(pick.filter);
    }),

    vscode.commands.registerCommand("tracedeck.refreshSidebar", async () => {
      if (!(await enable())) return;
      indexing = reindex();
      await indexing;
    }),

    vscode.commands.registerCommand("tracedeck.paste", async (arg?: string) => {
      const unit = await pickUnit(typeof arg === "string" ? arg : undefined);
      if (!unit) return void vscode.window.showWarningMessage("TraceDeck: put the cursor inside a function.");
      let raw = await vscode.env.clipboard.readText();
      let parsed = parseCard(raw);
      if (!parsed.ok) {
        raw = (await vscode.window.showInputBox({ prompt: `Clipboard is not a valid card (${parsed.error}). Paste the JSON here`, ignoreFocusOut: true })) ?? "";
        parsed = parseCard(raw);
      }
      if (!parsed.ok) return void vscode.window.showErrorMessage(`TraceDeck: invalid card: ${parsed.error}`);
      const known = new Set(units.map((u) => u.id));
      store.put(unit, { ...parsed.card, relations: parsed.card.relations.filter((r) => known.has(r.unit)) }, { model: "pasted" });
      notifyChange();
      void vscode.window.showInformationMessage(`TraceDeck: saved card for ${unit.name}.`);
    }),

    vscode.commands.registerCommand("tracedeck.installSkill", async () => {
      const enc = new TextEncoder();
      for (const base of [".claude/skills/tracedeck", ".agents/skills/tracedeck"]) {
        await vscode.workspace.fs.writeFile(vscode.Uri.joinPath(root, base, "SKILL.md"), enc.encode(SKILL_MD));
      }
      const mdTargets = ["AGENTS.md", "CLAUDE.md"].filter((f) => existsSync(path.join(root.fsPath, f)));
      if (mdTargets.length) {
        const choice = await vscode.window.showInformationMessage(
          `TraceDeck skill added. Also add a 2-line pointer to ${mdTargets.join(" & ")}?`,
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
        void vscode.window.showInformationMessage("TraceDeck skill added to .claude/skills and .agents/skills in this project.");
      }
    }),

    vscode.commands.registerCommand("tracedeck.copySetupPrompt", async () => {
      await vscode.env.clipboard.writeText(SETUP_PROMPT);
      void vscode.window.showInformationMessage("Setup prompt copied. Paste it into your AI chat.");
    }),

    vscode.languages.registerCodeLensProvider(Object.keys(LANG).map((language) => ({ language })), {
      onDidChangeCodeLenses: changed.event,
      async provideCodeLenses(doc) {
        if (!consented()) {
          const r = new vscode.Range(0, 0, 0, 0);
          return [new vscode.CodeLens(r, { title: "✨ TraceDeck: enable for this workspace", command: "tracedeck.enable" })];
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
                command: "tracedeck.inspect",
                arguments: [u.id],
              }),
            ];
          }
          return [
            new vscode.CodeLens(range, { title: `✨ Ask my AI · ${dot} ${crit.level} · ${callers} callers`, command: "tracedeck.ask", arguments: [u.id] }),
            new vscode.CodeLens(range, { title: `🔍 Graph`, command: "tracedeck.inspect", arguments: [u.id] }),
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

  // AI-written cards land in .tracedeck/inbox
  const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, ".tracedeck/inbox/*.json"));
  const ingest = async () => {
    if (!consented()) return;
    await ensureIndex();
    const res = ingestInbox({ dir, units, store });
    const folderRes = ingestFolderInbox({ dir, units, store: folderStore });
    if (res.accepted.length || folderRes.accepted.length) notifyChange();
    const rejected = [...res.rejected, ...folderRes.rejected];
    if (rejected.length) void vscode.window.showWarningMessage(`TraceDeck: ${rejected.length} card(s) rejected, see .tracedeck/rejected (${rejected[0]!.error}).`);
  };
  watcher.onDidCreate(ingest); watcher.onDidChange(ingest);
  ctx.subscriptions.push(watcher);

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  ctx.subscriptions.push(
    { dispose: () => { if (saveTimer) clearTimeout(saveTimer); } },
    vscode.workspace.onDidSaveTextDocument((d) => {
      if (!consented() || !EXT_LANG[path.extname(d.uri.fsPath)]) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { indexing = reindex(); }, 500);
    }),
  );

  if (consented()) void ensureIndex();
}

function card(u: Unit, c: Card, stale: boolean, graph: Graph): vscode.MarkdownString {
  const crit = scoreCriticality(computeSignals(u, graph));
  const md = new vscode.MarkdownString(undefined, true);
  md.isTrusted = { enabledCommands: ["tracedeck.inspect"] }; // card text is LLM-written: never allow other command: links
  const openArg = encodeURIComponent(JSON.stringify([u.id]));
  md.appendMarkdown(`[Open Inspector & Graph](command:tracedeck.inspect?${openArg})\n\n`);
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
