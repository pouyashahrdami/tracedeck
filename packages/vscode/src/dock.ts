import * as vscode from "vscode";
import { buildSubgraph, getGraphUnit, traceFlow, type Unit } from "../../engine/src/index.js";
import { AI_TARGET_LABELS, getConfiguredAiTarget } from "./aiRouter.js";
import { renderDock, type DockTab } from "./dockView.js";
import { formatUnitMarkdown, sameHtml } from "./inspectorCore.js";
import type { InspectorCallbacks } from "./inspector.js";

export interface DockDeps extends InspectorCallbacks {
  onOpenEditor(unitId: string): void;
  onBlast(unitId: string): void;
}

const HISTORY_MAX = 50;

/** Right-hand Inspector: follows the cursor, navigates by clicking callers/callees, keeps its own back/forward. */
export class DockProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private history: string[] = [];
  private cursor = -1;
  private tab: DockTab = "brief";
  private flowDirection: "downstream" | "upstream" = "downstream";
  private pinned = false;
  private lastHtml = "";
  private disposables: vscode.Disposable[] = [];
  private readonly unitChanged = new vscode.EventEmitter<string | undefined>();
  /** Fires when the dock's current function changes (cursor, click, Back/Forward). */
  readonly onDidChangeUnit = this.unitChanged.event;

  constructor(private readonly deps: DockDeps) {}

  get currentUnitId(): string | undefined {
    return this.current;
  }

  private get current(): string | undefined {
    return this.cursor >= 0 ? this.history[this.cursor] : undefined;
  }

  /** Cursor moved to another function: restart history there. Same function or pinned: no-op. */
  follow(unitId: string | undefined): void {
    if (this.pinned || !unitId || unitId === this.current) return;
    this.history = [unitId];
    this.cursor = 0;
    this.unitChanged.fire(unitId);
    this.refresh();
  }

  /** Explicit navigation (a click in the dock): keep history so Back works. */
  navigate(unitId: string): void {
    if (unitId === this.current) return;
    this.history = [...this.history.slice(0, this.cursor + 1), unitId].slice(-HISTORY_MAX);
    this.cursor = this.history.length - 1;
    this.unitChanged.fire(unitId);
    this.refresh();
  }

  private step(delta: -1 | 1): void {
    const next = this.cursor + delta;
    if (next < 0 || next >= this.history.length) return;
    this.cursor = next;
    this.jump(this.current);
    this.unitChanged.fire(this.current);
    this.refresh();
  }

  private jump(unitId: string | undefined): void {
    const u = unitId ? getGraphUnit(this.deps.getGraph(), unitId) : undefined;
    if (u) this.deps.onJump(u);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.disposeView();
    this.view = view;
    view.webview.options = { enableScripts: true };
    this.disposables.push(
      view.webview.onDidReceiveMessage((raw: unknown) => void this.onMessage(raw)),
      view.onDidChangeVisibility(() => view.visible && this.refresh()),
      view.onDidDispose(() => this.disposeView()),
    );
    this.refresh();
  }

  private async onMessage(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== "object") return;
    const m = raw as Record<string, unknown>;
    const id = typeof m.id === "string" ? m.id : undefined;
    const cur = this.current;
    switch (m.type) {
      case "tab":
        if (m.tab === "brief" || m.tab === "flow") { this.tab = m.tab; this.refresh(); }
        break;
      case "dir":
        this.flowDirection = m.dir === "upstream" ? "upstream" : "downstream";
        this.refresh();
        break;
      case "select":
        if (id) { this.jump(id); this.navigate(id); }
        break;
      case "back": this.step(-1); break;
      case "forward": this.step(1); break;
      case "pin": this.pinned = !this.pinned; this.refresh(); break;
      case "jump": this.jump(cur); break;
      case "ask": if (cur) this.deps.onAsk(cur); break;
      case "paste": if (cur) this.deps.onPaste(cur); break;
      case "blast": if (cur) this.deps.onBlast(cur); break;
      case "showGraph": void vscode.commands.executeCommand("tracedeck.showGraph"); break;
      case "openEditor": if (cur) this.deps.onOpenEditor(cur); break;
      case "followUp":
        if (cur && typeof m.question === "string" && m.question.trim()) this.deps.onFollowUp(cur, m.question.trim());
        break;
      case "copyMd": if (cur) await this.copyMarkdown(cur); break;
      case "explainMissing": if (cur) this.explainMissing(cur); break;
    }
  }

  private async copyMarkdown(unitId: string): Promise<void> {
    const graph = this.deps.getGraph();
    const sub = buildSubgraph(unitId, graph, 1);
    if (!sub) return;
    const md = formatUnitMarkdown(sub.center, this.deps.getCard(sub.center)?.card, graph.callersOf(unitId), graph.calleesOf(unitId));
    await vscode.env.clipboard.writeText(md);
    void vscode.window.setStatusBarMessage("TraceDeck: Copied unit summary as Markdown", 2500);
  }

  private explainMissing(unitId: string): void {
    const flow = traceFlow(this.deps.getGraph(), unitId, { direction: this.flowDirection });
    const ids = [...new Set(flow.steps.map((s) => s.unit))]
      .filter((u: Unit) => { const h = this.deps.getCard(u); return !h || h.status === "stale"; })
      .map((u) => u.id);
    if (ids.length) this.deps.onExplainMissing?.(ids);
  }

  refresh(): void {
    const view = this.view;
    if (!view || !view.visible) return;
    const graph = this.deps.getGraph();
    const unit = this.current ? getGraphUnit(graph, this.current) : undefined;
    const html = renderDock({
      graph,
      unit,
      hit: unit ? this.deps.getCard(unit) : undefined,
      tab: this.tab,
      flowDirection: this.flowDirection,
      canBack: this.cursor > 0,
      canForward: this.cursor < this.history.length - 1,
      pinned: this.pinned,
      aiLabel: AI_TARGET_LABELS[getConfiguredAiTarget()],
      getCard: (u) => this.deps.getCard(u),
    });
    // Skip identical renders so a reindex does not wipe a half-typed question.
    if (sameHtml(html, this.lastHtml)) return;
    this.lastHtml = html;
    view.webview.html = html;
  }

  private disposeView(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.view = undefined;
    this.lastHtml = "";
  }

  dispose(): void {
    this.disposeView();
    this.unitChanged.dispose();
  }
}
