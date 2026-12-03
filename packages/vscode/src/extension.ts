import * as vscode from "vscode";
import { cpus } from "node:os";
import path from "node:path";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import {
  indexFiles, buildGraph, computeSignals, scoreCriticality, packContext, buildPrompt, buildFollowUpPrompt,
  ingestInbox, unitKey, createCardStore, loadVerdict,
  createFolderStore, ingestFolderInbox, loadUnitCache, saveUnitCache,
  EXT_LANG, IGNORED_DIRS, GENERATED, SECRET, MAX_FILE_BYTES, loadIgnore, parseIgnore, IGNORE_FILE, createParsePool,
  type Unit, type Lang, type Graph, type IndexFilesInput, type UnitCache, type Card, type CardStore, type FolderStore,
} from "../../engine/src/index.ts";
import { InspectorController, type InspectorCallbacks } from "./inspector.ts";
import { DockProvider } from "./dock.ts";
import { GraphPanelProvider } from "./graphPanel.ts";
import { truncate } from "./inspectorView.ts";
import { AI_TARGET_LABELS, dispatchPromptToAi, getConfiguredAiTarget } from "./aiRouter.ts";
import { ExplorerProvider, UnitNode, type ExplorerFilter } from "./sidebar.ts";
import { findUnitAtCursor } from "./sidebarCore.ts";
import { registerCommands } from "./commands.ts";
import { watchGit, resolveGitDir } from "./gitWatch.ts";
import { launcherScripts } from "./launcher.ts";
import { SKILL_DIRS, upgradeSkill } from "./skill.ts";

const LANG: Record<string, Lang> = {
  typescript: "typescript", typescriptreact: "tsx",
  javascript: "javascript", javascriptreact: "javascript", python: "python", sql: "sql",
  go: "go", rust: "rust", java: "java",
};
const excludeGlob = (extra: string[]) => `{${[...IGNORED_DIRS.map((d) => `**/${d}/**`), ...extra].join(",")}}`;
const CONSENT_KEY = "tracedeck.consent";
const DEFAULT_MAX_FILES = 10000;
const CACHE_SAVE_DELAY_MS = 20_000; // a save of one file must not rewrite a big repo's whole cache
const BATCH_MAX = 12; // functions per batch prompt
const BATCH_CONTEXT_CHARS = 4000; // per-function context in a batch (single asks use 12000)

export function activate(ctx: vscode.ExtensionContext) {
  process.env.TRACEDECK_WASM_DIR = path.join(ctx.extensionPath, "dist", "wasm");
  const root = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!root) return;
  const dir = path.join(root.fsPath, ".tracedeck");
  // Unit ids and the CLI's git paths use `/` on every OS; path.relative would give `\\` on Windows.
  const toRel = (abs: string) => path.relative(root.fsPath, abs).split(path.sep).join("/");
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
    if (explorer.getLens() === "recent") explorer.refresh();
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
  const aiActions: InspectorCallbacks = {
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
        await dispatchBatchPrompt(pending, "in the execution flow");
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
  };
  const inspector = new InspectorController(aiActions);
  const dock = new DockProvider({
    ...aiActions,
    onOpenEditor: (id) => void vscode.commands.executeCommand("tracedeck.inspect", id),
    onBlast: (id) => void vscode.commands.executeCommand("tracedeck.blastRadius", id),
  });
  const graphPanel = new GraphPanelProvider({
    getGraph: () => graph,
    getCard: (u) => store.get(u),
    getCurrentUnitId: () => dock.currentUnitId,
    onSelect: (id) => void vscode.commands.executeCommand("tracedeck.revealUnit", id),
    onJump: (id) => { const u = units.find((x) => x.id === id); if (u) jumpToUnit(u); },
  });
  ctx.subscriptions.push(inspector, dock, graphPanel, dock.onDidChangeUnit((id) => graphPanel.setUnit(id)));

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
    isConsented: consented,
    getUnits: nonClassUnits,
    getGraph: () => graph,
    getCard: (u) => store.get(u)?.card,
    getTrail: () => trailIds.map((id) => units.find((u) => u.id === id)).filter((u): u is Unit => !!u),
    getStatus: getUnitStatus,
    getFolderStatus,
  });

  const applyFilter = (f: ExplorerFilter) => explorer.setFilter(f);

  const unitAtCursor = () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed) return undefined;
    return findUnitAtCursor(units, toRel(ed.document.uri.fsPath), ed.selection.active.line);
  };

  const explorerView = vscode.window.createTreeView("tracedeck.explorer", { treeDataProvider: explorer });
  explorer.attachView(explorerView);
  void vscode.commands.executeCommand("setContext", "tracedeck.lens", explorer.getLens());

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = "tracedeck.search";
  let indexState: "off" | "indexing" | "ready" | "failed" = "off";
  let progress = "";
  const updateStatusBar = () => {
    const label = AI_TARGET_LABELS[getConfiguredAiTarget()];
    statusBar.text = {
      off: "$(sparkle) TraceDeck",
      indexing: `$(sync~spin) TraceDeck: indexing${progress ? ` ${progress}` : ""}`,
      ready: `$(sparkle) TraceDeck: ${units.length} functions`,
      failed: "$(warning) TraceDeck: index errors",
    }[indexState];
    statusBar.backgroundColor = indexState === "failed" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    statusBar.tooltip = `Click to search functions. AI target: ${label} (change with "TraceDeck: Select AI Target")`;
    statusBar.show();
  };
  updateStatusBar();

  let cursorTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleDockFollow = () => {
    if (!vscode.workspace.getConfiguration("tracedeck").get<boolean>("followCursor", true)) return;
    if (cursorTimer) clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => dock.follow(unitAtCursor()?.id), 120);
  };

  ctx.subscriptions.push(
    statusBar,
    explorerView,
    { dispose: () => { if (cursorTimer) clearTimeout(cursorTimer); } },
    vscode.window.registerWebviewViewProvider("tracedeck.dock", dock, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider("tracedeck.graph", graphPanel, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.onDidChangeActiveTextEditor(scheduleDockFollow),
    vscode.window.onDidChangeTextEditorSelection(scheduleDockFollow),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("tracedeck.aiTarget")) {
        updateStatusBar();
        dock.refresh();
        inspector.refresh();
      }
    }),
  );

  const notifyChange = () => {
    changed.fire();
    inspector.refresh();
    explorer.refresh();
    dock.refresh();
    graphPanel.refresh();
  };

  const unitCache: UnitCache = loadUnitCache(dir, ctx.extension.packageJSON.version); // warm start; the CLI shares this file
  let reindexGen = 0;
  // Stable paths for agents (named in the skill); rewritten each index so they follow extension upgrades.
  const writeCliLauncher = () => {
    try {
      const bin = path.join(dir, "bin");
      mkdirSync(bin, { recursive: true });
      const { sh, cmd } = launcherScripts({ root: root!.fsPath, cli: path.join(ctx.extensionPath, "dist", "cli.js"), nodeExe: process.execPath });
      writeFileSync(path.join(bin, "tracedeck"), sh);
      chmodSync(path.join(bin, "tracedeck"), 0o755);
      writeFileSync(path.join(bin, "tracedeck.cmd"), cmd);
    } catch (err) {
      log.appendLine(`could not write CLI launcher: ${err instanceof Error ? err.message : err}`);
    }
  };
  // A skill installed by an older TraceDeck would keep telling agents the old commands; refresh the ones that exist.
  const upgradeInstalledSkills = () => {
    for (const base of SKILL_DIRS) {
      const file = path.join(root!.fsPath, base, "SKILL.md");
      try {
        const next = existsSync(file) ? upgradeSkill(readFileSync(file, "utf8")) : undefined;
        if (next) {
          writeFileSync(file, next);
          log.appendLine(`updated ${base}/SKILL.md to this TraceDeck version's skill`);
        }
      } catch (err) {
        log.appendLine(`could not update ${base}/SKILL.md: ${err instanceof Error ? err.message : err}`);
      }
    }
  };
  const readIgnore = () => {
    try {
      return loadIgnore(root.fsPath);
    } catch (err) {
      warn(`cannot read ${IGNORE_FILE}: ${err instanceof Error ? err.message : err}`);
      return parseIgnore("");
    }
  };
  let userIgnore = readIgnore();
  async function reindex() {
    const gen = ++reindexGen;
    indexState = "indexing";
    updateStatusBar();
    userIgnore = readIgnore(); // re-read so an edit to .tracedeckignore applies on the next index
    const maxFiles = Math.max(1000, vscode.workspace.getConfiguration("tracedeck").get<number>("maxFiles", DEFAULT_MAX_FILES));
    const found = await vscode.workspace.findFiles("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,py,sql,go,rs,java}", excludeGlob(userIgnore.dirGlobs), maxFiles);
    if (found.length >= maxFiles) warn(`indexed only the first ${maxFiles} files; the rest are not covered. Raise "tracedeck.maxFiles" to cover more (uses more memory).`);
    const files = found.filter((u) => !SECRET.test(u.fsPath) && !GENERATED.test(u.fsPath) && !userIgnore.ignores(toRel(u.fsPath)));
    const inputs: IndexFilesInput[] = [];
    const failed: string[] = [];
    const tooBig: string[] = [];
    const STAT_CHUNK = 128; // parallel stats instead of one blocking statSync per file
    for (let i = 0; i < files.length; i += STAT_CHUNK) {
      await Promise.all(files.slice(i, i + STAT_CHUNK).map(async (f) => {
        const lang = EXT_LANG[path.extname(f.fsPath)];
        if (!lang) return;
        const rel = toRel(f.fsPath);
        try {
          const st = await stat(f.fsPath);
          if (st.size > MAX_FILE_BYTES) {
            log.appendLine(`skipped (over ${MAX_FILE_BYTES / 1000} KB): ${rel}`);
            tooBig.push(rel);
            return;
          }
          inputs.push({ path: rel, lang, stamp: `${st.mtimeMs}:${st.size}`, read: () => readFileSync(f.fsPath, "utf8") });
        } catch (err) {
          failed.push(rel);
          log.appendLine(`index failed: ${rel}: ${err instanceof Error ? err.message : err}`);
        }
      }));
    }
    inputs.sort((a, b) => (a.path < b.path ? -1 : 1)); // parallel stats finish out of order; keep unit order stable
    // Many changed files (a first index, a big checkout): parse them on worker threads so it takes minutes less and the window stays responsive.
    const workerFile = path.join(ctx.extensionPath, "dist", "parseWorker.js");
    const pool = existsSync(workerFile) ? createParsePool(workerFile, Math.max(1, Math.min(4, cpus().length - 1))) : undefined;
    let indexed;
    try {
      indexed = await indexFiles(inputs, unitCache, {
        pool,
        onProgress: (done, total) => {
          progress = `${Math.round((done / total) * 100)}%`;
          updateStatusBar();
        },
      });
    } finally {
      progress = "";
      void pool?.close();
    }
    const { units: all, failed: parseFailed } = indexed;
    for (const f of parseFailed) log.appendLine(`index failed: ${f.path}: ${f.error}`);
    failed.push(...parseFailed.map((f) => f.path));
    if (gen !== reindexGen) return; // a newer run started; its result wins
    units = all;
    graph = buildGraph(all);
    try {
      saveUnitCache(dir, unitCache, ctx.extension.packageJSON.version);
    } catch (err) {
      log.appendLine(`could not save index cache: ${err instanceof Error ? err.message : err}`);
    }
    writeCliLauncher();
    upgradeInstalledSkills();
    notifyChange();
    indexState = failed.length ? "failed" : "ready";
    updateStatusBar();
    if (failed.length) warn(`${failed.length} file(s) could not be indexed (first: ${failed[0]}).`);
    if (tooBig.length) warn(`${tooBig.length} file(s) over ${MAX_FILE_BYTES / 1_000_000} MB were skipped (first: ${tooBig[0]}).`);
  }
  const ensureIndex = () => (indexing ??= reindex());

  let cacheTimer: ReturnType<typeof setTimeout> | undefined;
  const flushCache = () => {
    if (cacheTimer) clearTimeout(cacheTimer);
    cacheTimer = undefined;
    try {
      saveUnitCache(dir, unitCache, ctx.extension.packageJSON.version);
    } catch (err) {
      log.appendLine(`could not save index cache: ${err instanceof Error ? err.message : err}`);
    }
  };
  const scheduleCacheSave = () => {
    cacheTimer ??= setTimeout(flushCache, CACHE_SAVE_DELAY_MS);
  };
  ctx.subscriptions.push({ dispose: () => cacheTimer && flushCache() });

  async function reindexFile(fsPath: string) {
    if (!indexing) return reindex();
    await indexing;
    const lang = EXT_LANG[path.extname(fsPath)];
    const rel = toRel(fsPath);
    if (!lang || SECRET.test(fsPath) || GENERATED.test(fsPath) || rel.split("/").some((seg) => IGNORED_DIRS.includes(seg)) || userIgnore.ignores(rel)) return;
    const gen = ++reindexGen;
    try {
      const st = await stat(fsPath);
      if (st.size > MAX_FILE_BYTES) return;
      const { units: fileUnits, failed } = await indexFiles(
        [{ path: rel, lang, stamp: `${st.mtimeMs}:${st.size}`, read: () => readFileSync(fsPath, "utf8") }],
        unitCache,
      );
      if (gen !== reindexGen) return;
      if (failed.length) {
        for (const f of failed) log.appendLine(`index failed: ${f.path}: ${f.error}`);
        return;
      }
      units = [...units.filter((u) => u.path !== rel), ...fileUnits].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.startLine - b.startLine));
      graph = buildGraph(units);
      scheduleCacheSave();
      notifyChange();
      updateStatusBar();
    } catch (err) {
      log.appendLine(`incremental index failed: ${rel}: ${err instanceof Error ? err.message : err}`);
    }
  }

  const unitAt = (doc: vscode.TextDocument, line: number) => {
    const rel = toRel(doc.uri.fsPath);
    return units.find((u) => u.id.startsWith(rel + "#") && u.startLine === line && u.kind !== "class");
  };

  async function enable(): Promise<boolean> {
    if (consented()) return true;
    const pick = await vscode.window.showInformationMessage(
      "TraceDeck reads your source to build prompts. Nothing is sent anywhere by this extension: you choose which AI receives each prompt. Cards are stored in .tracedeck/ (add it to .gitignore). Secrets files (.env, keys) are skipped.",
      { modal: true }, "Enable for this workspace");
    if (!pick) return false;
    await ctx.workspaceState.update(CONSENT_KEY, true);
    explorer.refresh();
    void ensureIndex();
    return true;
  }

  function promptFor(unit: Unit, maxChars = 12000) {
    const pack = packContext(unit, graph, { maxChars });
    const outPath = path.posix.join(".tracedeck", "inbox", unitKey(unit.id) + ".json");
    return { ...buildPrompt(unit, pack, { outPath }), outPath };
  }

  /** One prompt can only carry so much context; send the first batch and say how many remain (cards land, re-run for the next). */
  async function dispatchBatchPrompt(pending: Unit[], scope: string) {
    if (pending.length === 0) return;
    const batch = pending.slice(0, BATCH_MAX);
    const blocks = batch.map((u) => {
      const p = promptFor(u, BATCH_CONTEXT_CHARS);
      return `### ${u.id} -> ${p.outPath}\n${p.user}`;
    });
    lastPrompt = `${promptFor(batch[0]!).system}\n\nExplain each of these ${batch.length} functions ${scope}, writing one JSON card per path:\n\n${blocks.join("\n\n---\n\n")}`;
    await dispatchPromptToAi(lastPrompt);
    if (pending.length > batch.length) {
      void vscode.window.showInformationMessage(
        `TraceDeck: sent ${batch.length} of ${pending.length} functions. Run the command again once the cards land to do the next batch.`,
      );
    }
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
    const rel = toRel(ed.document.uri.fsPath);
    return findUnitAtCursor(units, rel, ed.selection.active.line);
  }

  ctx.subscriptions.push(
    ...registerCommands({
      root, dir, store, folderStore, explorer, inspector, dock,
      units: () => units,
      graph: () => graph,
      lastPrompt: () => lastPrompt,
      setLastPrompt: (p) => { lastPrompt = p; },
      enable, ensureIndex,
      reindex: () => (indexing = reindex()),
      pickUnit, promptFor, dispatchBatchPrompt, openMarkdown, applyFilter, jumpToUnit, recordTrail, revealUnit, notifyChange, nonClassUnits,
    }),
  );

  ctx.subscriptions.push(
    vscode.languages.registerCodeLensProvider(Object.keys(LANG).map((language) => ({ language })), {
      onDidChangeCodeLenses: changed.event,
      async provideCodeLenses(doc) {
        if (!consented()) {
          const r = new vscode.Range(0, 0, 0, 0);
          return [new vscode.CodeLens(r, { title: "✨ TraceDeck: enable for this workspace", command: "tracedeck.enable" })];
        }
        await ensureIndex();
        const rel = toRel(doc.uri.fsPath);
        const verdict = loadVerdict(dir, root.fsPath, units).verdict;
        return units.filter((u) => u.id.startsWith(rel + "#") && u.kind !== "class").flatMap((u) => {
          const range = new vscode.Range(u.startLine, 0, u.startLine, 0);
          const ai = verdict && !verdict.stale.has(u.id) ? verdict.byUnit.get(u.id) : undefined;
          // The AI's judgment goes first: it overrides the static dot, which can rate a money change LOW.
          const aiLens = ai ? [new vscode.CodeLens(range, { title: `${ai.level === "HIGH" ? "🔴" : ai.level === "MEDIUM" ? "🟡" : "🟢"} AI: ${ai.level} · ${truncate(ai.why, 70)}`, command: "tracedeck.showAiReview" })] : [];
          const hit = store.get(u);
          const crit = scoreCriticality(computeSignals(u, graph));
          const dot = crit.level === "HIGH" ? "🔴" : crit.level === "MEDIUM" ? "🟡" : "🟢";
          const callers = graph.callersOf(u.id).length;
          if (hit) {
            const short = truncate(hit.card.summary, 52);
            return [
              ...aiLens,
              new vscode.CodeLens(range, {
                title: `${dot} ${crit.level} · ${short} · ${callers} callers${hit.status === "stale" ? " · ⚠ stale" : ""}`,
                command: "tracedeck.inspect",
                arguments: [u.id],
              }),
            ];
          }
          return [
            ...aiLens,
            new vscode.CodeLens(range, { title: `✨ Ask my AI · ${dot} ${crit.level} · ${callers} callers`, command: "tracedeck.ask", arguments: [u.id] }),
            new vscode.CodeLens(range, { title: `🔍 Graph`, command: "tracedeck.inspect", arguments: [u.id] }),
          ];
        });
      },
    }),

    vscode.languages.registerHoverProvider(Object.keys(LANG).map((language) => ({ language })), {
      provideHover(doc, pos) {
        const rel = toRel(doc.uri.fsPath);
        const u = findUnitAtCursor(units, rel, pos.line) ?? unitAt(doc, pos.line);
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

  // The agent's judgment of a change (see the skill) lands in .tracedeck/verdict.json
  const verdictWatcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, ".tracedeck/verdict.json"));
  const onVerdict = async () => {
    if (!consented()) return;
    await ensureIndex();
    const { verdict, problem } = loadVerdict(dir, root.fsPath, units);
    if (problem) return void vscode.window.showWarningMessage(`TraceDeck: ${problem}`);
    if (!verdict) return;
    changed.fire(); // CodeLenses show the AI level
    const n = (l: string) => [...verdict.byUnit.values()].filter((i) => i.level === l).length;
    const open = await vscode.window.showInformationMessage(`TraceDeck: AI review ready. ${n("HIGH")} HIGH, ${n("MEDIUM")} MEDIUM, ${n("LOW")} LOW.`, "Open review");
    if (open) void vscode.commands.executeCommand("tracedeck.showAiReview");
  };
  verdictWatcher.onDidCreate(onVerdict); verdictWatcher.onDidChange(onVerdict);
  ctx.subscriptions.push(verdictWatcher);

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  ctx.subscriptions.push(
    { dispose: () => { if (saveTimer) clearTimeout(saveTimer); } },
    vscode.workspace.onDidSaveTextDocument((d) => {
      if (consented() && path.basename(d.uri.fsPath) === IGNORE_FILE) {
        indexing = reindex();
        return;
      }
      if (!consented() || !EXT_LANG[path.extname(d.uri.fsPath)]) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { indexing = reindexFile(d.uri.fsPath); }, 500);
    }),
  );

  // A checkout/pull/rebase rewrites many files without a save, so re-index when git moves HEAD.
  const gitDir = resolveGitDir(root.fsPath);
  if (gitDir) {
    ctx.subscriptions.push({ dispose: watchGit(gitDir, () => { if (consented()) indexing = reindex(); }) });
  }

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
