import * as vscode from "vscode";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  rankHubs, parseCard, blastRadius, buildTourMarkdown, buildMapMarkdown, formatHubs, formatDead, formatCycles,
  parseDiffRanges, buildReviewMarkdown, rankChangedUnits, loadVerdict, createReviewStore, parseFileHistory, buildFolderPrompt, buildTreePrompt, foldersBottomUp,
  type Unit, type Graph, type CardStore, type FolderStore, type FileHistory,
} from "../../engine/src/index.ts";
import { SKILL_MD, VERDICT_GUIDE, SKILL_DIRS, SETUP_PROMPT, AGENT_POINTER_MARKER, AGENT_POINTER_SNIPPET } from "./skill.ts";
import { addReviewHook } from "./reviewHook.ts";
import { dispatchPromptToAi, pickAiTarget } from "./aiRouter.ts";
import type { InspectorController } from "./inspector.ts";
import type { DockProvider } from "./dock.ts";
import { ExplorerProvider, FileNode, FolderNode, UnitNode, type ExplorerFilter } from "./sidebar.ts";
import { LENS_LABELS, searchUnits, type Lens } from "./sidebarCore.ts";

const git = promisify(execFile);

/** Everything the commands need from activate(); state is read through getters because it is reassigned on reindex. */
const TREE_MAX_FUNCTIONS = 200; // one agent run; most-called functions first, the rest on a re-run

export interface CommandDeps {
  root: vscode.Uri;
  dir: string;
  store: CardStore;
  folderStore: FolderStore;
  explorer: ExplorerProvider;
  units(): Unit[];
  graph(): Graph;
  lastPrompt(): string;
  setLastPrompt(p: string): void;
  enable(): Promise<boolean>;
  ensureIndex(): Promise<void>;
  reindex(): Promise<void>;
  pickUnit(arg?: string | UnitNode): Promise<Unit | undefined>;
  promptFor(u: Unit): { system: string; user: string; outPath: string };
  dispatchBatchPrompt(pending: Unit[], scope: string): Promise<void>;
  openMarkdown(content: string): Promise<void>;
  applyFilter(f: ExplorerFilter): void;
  jumpToUnit(u: Unit): void;
  recordTrail(u: Unit): void;
  revealUnit(u: Unit): Promise<void>;
  notifyChange(): void;
  nonClassUnits(): Unit[];
  inspector: InspectorController;
  dock: DockProvider;
}

export function registerCommands(d: CommandDeps): vscode.Disposable[] {
  const { root, dir, store, folderStore, explorer, inspector, dock, enable, ensureIndex, pickUnit, promptFor, dispatchBatchPrompt, openMarkdown, applyFilter, jumpToUnit, recordTrail, revealUnit, notifyChange, nonClassUnits } = d;
  const reviewStore = createReviewStore(dir);
  const HISTORY_DAYS = 90;
  const WHY_TOP = 8;

  /** Changes against HEAD, or against where this branch left `base`; ranked. Undefined (after telling the user) when there is nothing to review. */
  async function changedUnits(base?: string) {
    if (!(await enable())) return undefined;
    await ensureIndex();
    let diff: string;
    try {
      const from = base ? (await git("git", ["merge-base", base, "HEAD"], { cwd: root.fsPath })).stdout.trim() : "HEAD";
      diff = (await git("git", ["diff", "-U0", "--relative", "--no-color", "--no-ext-diff", from], { cwd: root.fsPath, maxBuffer: 32 * 1024 * 1024 })).stdout;
    } catch (err) {
      void vscode.window.showErrorMessage(`TraceDeck: git diff failed (${err instanceof Error ? err.message : err}).`);
      return undefined;
    }
    if (!diff.trim()) {
      void vscode.window.showInformationMessage(`TraceDeck: no changes against ${base ?? "HEAD"}.`);
      return undefined;
    }
    const changes = parseDiffRanges(diff);
    return { changes, ranked: rankChangedUnits(d.units(), d.graph(), changes) };
  }

  /** One git call for the whole repo; the review still works without it. */
  async function recentHistory(): Promise<Map<string, FileHistory> | undefined> {
    try {
      const { stdout } = await git("git", ["log", "--no-merges", `--since=${HISTORY_DAYS}.days`, "--relative", "--name-only", "--format=@%an"], { cwd: root.fsPath, maxBuffer: 64 * 1024 * 1024 });
      return parseFileHistory(stdout);
    } catch {
      return undefined;
    }
  }

  /** Subjects of the last commits that touched this function's lines. */
  async function whyOf(u: Unit): Promise<string[]> {
    try {
      const { stdout } = await git("git", ["log", "--no-merges", "-n", "3", "--format=%s", "-s", `-L${u.startLine + 1},${u.endLine + 1}:${u.path}`], { cwd: root.fsPath, maxBuffer: 4 * 1024 * 1024 });
      return stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  async function reviewChanges(scope?: string, base?: string) {
    const changed = await changedUnits(base);
    if (!changed) return;
    const top = changed.ranked.slice(0, WHY_TOP).map((r) => r.u);
    const [history, whys] = await Promise.all([recentHistory(), Promise.all(top.map(whyOf))]);
    const why = new Map(top.map((u, i) => [u.id, whys[i]!] as const));
    await openMarkdown(buildReviewMarkdown(d.units(), d.graph(), changed.changes, {
      isReviewed: (u) => reviewStore.isReviewed(u), scope, history, historyDays: HISTORY_DAYS, why, verdict: loadVerdict(dir, root.fsPath, d.units()).verdict,
    }));
  }

  /** main or master, whichever exists: what "this branch" is compared with. */
  async function defaultBranch(): Promise<string | undefined> {
    for (const b of ["main", "master"]) {
      try {
        await git("git", ["rev-parse", "--verify", "--quiet", b], { cwd: root.fsPath });
        return b;
      } catch {
        // try the next name
      }
    }
    return undefined;
  }

  return [
    vscode.commands.registerCommand("tracedeck.enable", enable),
    vscode.commands.registerCommand("tracedeck.showDock", () => vscode.commands.executeCommand("tracedeck.dock.focus")),
    vscode.commands.registerCommand("tracedeck.showGraph", () => vscode.commands.executeCommand("tracedeck.graph.focus")),

    vscode.commands.registerCommand("tracedeck.inspect", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("TraceDeck: put the cursor inside a function.");
      recordTrail(unit);
      void revealUnit(unit);
      inspector.open(unit.id);
    }),

    vscode.commands.registerCommand("tracedeck.revealUnit", async (id?: string) => {
      const unit = id ? d.units().find((u) => u.id === id) : undefined;
      if (!unit) return;
      jumpToUnit(unit);
      dock.navigate(unit.id);
    }),

    vscode.commands.registerCommand("tracedeck.setLens", async () => {
      const current = explorer.getLens();
      const pick = await vscode.window.showQuickPick(
        (Object.keys(LENS_LABELS) as Lens[]).map((lens) => ({ label: LENS_LABELS[lens], description: lens === current ? "Current" : undefined, lens })),
        { placeHolder: "What should the TraceDeck tree show?" },
      );
      if (pick) explorer.setLens(pick.lens);
    }),

    vscode.commands.registerCommand("tracedeck.ask", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("TraceDeck: put the cursor inside a function.");
      const p = promptFor(unit);
      const prompt = `${p.system}\n\n${p.user}`;
      d.setLastPrompt(prompt);
      await dispatchPromptToAi(prompt, p.outPath);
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
              ? path.relative(root.fsPath, vscode.window.activeTextEditor.document.uri.fsPath).split(path.sep).join("/")
              : undefined;
      if (!targetPath) return;
      const pending = d.units().filter((u) => u.path === targetPath && u.kind !== "class" && store.get(u)?.status !== "fresh");
      if (pending.length === 0) {
        return void vscode.window.showInformationMessage(`TraceDeck: all functions in ${path.basename(targetPath)} already have fresh cards.`);
      }
      await dispatchBatchPrompt(pending, `in ${targetPath}`);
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
      for (const u of d.units()) {
        const hit = store.get(u);
        if (hit) summaries.set(u.id, hit.card.summary);
      }
      const { prompt } = buildFolderPrompt(targetFolder, d.units(), d.graph(), summaries);
      mkdirSync(path.join(dir, "inbox"), { recursive: true });
      d.setLastPrompt(prompt);
      await dispatchPromptToAi(prompt);
    }),

    vscode.commands.registerCommand("tracedeck.explainFolderFunctions", async (node?: FolderNode | string) => {
      if (!(await enable())) return;
      await ensureIndex();
      const folder =
        node instanceof FolderNode
          ? node.folder.path
          : typeof node === "string"
            ? node
            : vscode.window.activeTextEditor
              ? path.posix.dirname(path.relative(root.fsPath, vscode.window.activeTextEditor.document.uri.fsPath).replace(/\\/g, "/"))
              : undefined;
      if (!folder) return;
      const inFolder = (p: string) => folder === "." || p.replace(/\\/g, "/").startsWith(`${folder}/`);
      const pending = d.units().filter((u) => u.kind !== "class" && inFolder(u.path) && store.get(u)?.status !== "fresh");
      if (pending.length === 0) {
        return void vscode.window.showInformationMessage(`TraceDeck: every function in ${folder} already has a fresh card.`);
      }
      await dispatchBatchPrompt(pending, `in ${folder}/ (including subfolders)`);
    }),

    vscode.commands.registerCommand("tracedeck.explainTree", async (node?: FolderNode | string) => {
      if (!(await enable())) return;
      await ensureIndex();
      const folder =
        node instanceof FolderNode
          ? node.folder.path
          : typeof node === "string"
            ? node
            : vscode.window.activeTextEditor
              ? path.posix.dirname(path.relative(root.fsPath, vscode.window.activeTextEditor.document.uri.fsPath).replace(/\\/g, "/"))
              : undefined;
      if (!folder) return;
      const inFolder = (p: string) => folder === "." || p.replace(/\\/g, "/").startsWith(`${folder}/`);
      const all = d.units();
      const pending = all
        .filter((u) => u.kind !== "class" && inFolder(u.path) && store.get(u)?.status !== "fresh")
        .sort((a, b) => d.graph().callersOf(b.id).length - d.graph().callersOf(a.id).length);
      const functions = pending.slice(0, TREE_MAX_FUNCTIONS).map((u) => ({ id: u.id, outPath: d.promptFor(u).outPath }));
      const folders = foldersBottomUp(folder, all).filter((f) => folderStore.get(f, all)?.status !== "fresh");
      if (functions.length === 0 && folders.length === 0) {
        return void vscode.window.showInformationMessage(`TraceDeck: everything in ${folder} already has a fresh card.`);
      }
      const system = pending[0] ? d.promptFor(pending[0]).system : "";
      mkdirSync(path.join(dir, "inbox"), { recursive: true });
      const prompt = buildTreePrompt({ folder, system, functions, folders });
      d.setLastPrompt(prompt);
      await dispatchPromptToAi(prompt);
      if (pending.length > functions.length) {
        void vscode.window.showInformationMessage(
          `TraceDeck: covered the ${functions.length} most-used of ${pending.length} functions. Run it again afterwards for the rest.`,
        );
      }
    }),

    vscode.commands.registerCommand("tracedeck.explainTopHubs", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      const pending = rankHubs(d.graph(), 12)
        .map((h) => h.unit)
        .filter((u) => store.get(u)?.status !== "fresh")
        .slice(0, 5);
      if (pending.length === 0) {
        return void vscode.window.showInformationMessage("TraceDeck: all top hubs already have fresh cards.");
      }
      await dispatchBatchPrompt(pending, "(architectural hubs)");
    }),

    vscode.commands.registerCommand("tracedeck.search", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      if (nonClassUnits().length === 0) return void vscode.window.showInformationMessage("TraceDeck: no indexed functions yet.");
      const qp = vscode.window.createQuickPick<vscode.QuickPickItem & { unit: Unit }>();
      qp.placeholder = "Function name. Narrow with effect:db, effect:net, effect:fs, path:src/";
      const item = (unit: Unit, detail?: string) => ({
        label: unit.qualifiedName, description: `${unit.path}:${unit.startLine + 1}`, detail, unit, alwaysShow: true,
      });
      const update = (query: string) => {
        const graph = d.graph();
        qp.items = query.trim()
          ? searchUnits(
              nonClassUnits(), query,
              (u) => { const h = store.get(u); return { status: !h ? "unexplained" : h.status === "stale" ? "stale" : "explained", summary: h?.card.summary }; },
              graph, (u) => store.get(u)?.card.effects ?? [], 50,
            ).map((h) => item(h.unit, h.summary))
          : rankHubs(graph, 30).map((h) => item(h.unit, `${h.callers} callers`));
      };
      update("");
      qp.onDidChangeValue(update);
      qp.onDidAccept(() => {
        const pick = qp.selectedItems[0];
        qp.hide();
        if (pick) {
          jumpToUnit(pick.unit);
          dock.navigate(pick.unit.id);
        }
      });
      qp.onDidHide(() => qp.dispose());
      qp.show();
    }),

    vscode.commands.registerCommand("tracedeck.blastRadius", async (arg?: string | UnitNode) => {
      if (!(await enable())) return;
      const unit = await pickUnit(arg);
      if (!unit) return void vscode.window.showWarningMessage("TraceDeck: put the cursor inside a function.");
      const r = blastRadius(unit.id, d.graph());
      if (!r) return;
      if (r.affected.length === 0) return void vscode.window.showInformationMessage(`TraceDeck: nothing in the index calls ${unit.name}, so changing it reaches no other indexed function.`);
      dock.navigate(unit.id); // the Brief's "Reaches" section lists entry points and sensitive code as clickable names
      await vscode.commands.executeCommand("tracedeck.dock.focus");
    }),

    vscode.commands.registerCommand("tracedeck.reviewChanges", () => reviewChanges()),

    vscode.commands.registerCommand("tracedeck.reviewWithAi", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      const main = await defaultBranch();
      const pick = await vscode.window.showQuickPick(
        [
          { label: "Uncommitted changes", description: "vs HEAD", base: undefined as string | undefined },
          ...(main ? [{ label: `This branch`, description: `everything since it left ${main}, committed work included`, base: main as string | undefined }] : []),
        ],
        { placeHolder: "What should the AI review?" },
      );
      if (!pick) return;
      const prompt = [
        `Review ${pick.base ? `this branch against ${pick.base}` : "my uncommitted changes"} with TraceDeck and decide which functions need a human to look at them. Do not edit source files.`,
        (pick.base ? `Add \`--base ${pick.base}\` to every tracedeck review command` : "Run tracedeck review without --base (uncommitted changes)") + `, and put "base": ${JSON.stringify(pick.base ?? "HEAD")} in the verdict.`,
        "",
        VERDICT_GUIDE,
      ].join("\n");
      d.setLastPrompt(prompt);
      await dispatchPromptToAi(prompt);
    }),

    vscode.commands.registerCommand("tracedeck.installReviewHook", async () => {
      const file = path.join(root.fsPath, ".claude", "settings.json");
      const r = addReviewHook(existsSync(file) ? readFileSync(file, "utf8") : undefined, await defaultBranch());
      if (!r.ok) return void vscode.window.showErrorMessage(`TraceDeck: ${r.error}`);
      if (!r.changed) return void vscode.window.showInformationMessage("TraceDeck: the review hook is already installed in .claude/settings.json.");
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, r.text);
      void vscode.window.showInformationMessage("TraceDeck: Claude Code will now keep working until it has written its review verdict (.claude/settings.json, Stop hook).");
    }),

    vscode.commands.registerCommand("tracedeck.showAiReview", () => {
      const base = loadVerdict(dir, root.fsPath, d.units()).verdict?.base;
      return reviewChanges(undefined, base && base !== "HEAD" ? base : undefined);
    }),

    vscode.commands.registerCommand("tracedeck.reviewScope", async () => {
      // Only a real file inside the workspace gives a folder guess; the review document or a scratch buffer must not.
      const active = vscode.window.activeTextEditor?.document.uri;
      const rel = active?.scheme === "file" ? path.relative(root.fsPath, active.fsPath) : "";
      const guess = rel && !rel.startsWith("..") ? path.posix.dirname(rel.split(path.sep).join("/")) : "";
      const scope = await vscode.window.showInputBox({
        title: "Review changes: which folder was this work meant to touch?",
        prompt: "Changed functions outside this folder are flagged.",
        value: guess === "." ? "" : guess,
      });
      if (scope?.trim()) await reviewChanges(scope.trim());
    }),

    vscode.commands.registerCommand("tracedeck.markReviewed", async () => {
      const changed = await changedUnits();
      if (!changed) return;
      reviewStore.mark(changed.ranked.map((r) => r.u));
      void vscode.window.showInformationMessage(`TraceDeck: marked ${changed.ranked.length} changed functions as reviewed. A mark clears when that function is edited again.`);
    }),

    vscode.commands.registerCommand("tracedeck.tour", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      await openMarkdown(buildTourMarkdown(d.graph(), d.units(), (u) => store.get(u)?.card.summary));
    }),

    vscode.commands.registerCommand("tracedeck.insights", async () => {
      if (!(await enable())) return;
      await ensureIndex();
      const reports: (vscode.QuickPickItem & { build: (g: Graph) => string })[] = [
        { label: "Codebase map", description: "areas, entry points, hubs, risky code", build: (g) => buildMapMarkdown(g) },
        { label: "Most connected functions", description: "what everything leans on", build: (g) => formatHubs(g, 40) },
        { label: "Unreferenced functions", description: "dead-code candidates", build: (g) => formatDead(g) },
        { label: "Circular dependencies", description: "file and function cycles", build: (g) => formatCycles(g) },
      ];
      const pick = await vscode.window.showQuickPick(reports, { placeHolder: "What do you want to know about this codebase?" });
      if (pick) await openMarkdown(pick.build(d.graph()));
    }),

    vscode.commands.registerCommand("tracedeck.openChat", async () => {
      const last = d.lastPrompt();
      if (!last) return void vscode.window.showWarningMessage("TraceDeck: run Ask AI first.");
      await dispatchPromptToAi(last);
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
      const pick = await vscode.window.showQuickPick(items, { placeHolder: "Filter the TraceDeck tree" });
      if (pick) applyFilter(pick.filter);
    }),

    vscode.commands.registerCommand("tracedeck.refreshSidebar", async () => {
      if (!(await enable())) return;
      await d.reindex();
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
      const known = new Set(d.units().map((u) => u.id));
      store.put(unit, { ...parsed.card, relations: parsed.card.relations.filter((r) => known.has(r.unit)) }, { model: "pasted" });
      notifyChange();
      void vscode.window.showInformationMessage(`TraceDeck: saved card for ${unit.name}.`);
    }),

    vscode.commands.registerCommand("tracedeck.installSkill", async () => {
      const enc = new TextEncoder();
      for (const base of SKILL_DIRS) {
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
  ];
}
