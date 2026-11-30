import * as vscode from "vscode";
import type { CardHit, Graph, Unit } from "../../engine/src/index.js";
import { renderGraphPanel } from "./graphView.js";
import { sameHtml } from "./inspectorCore.js";

export interface GraphPanelDeps {
  getGraph(): Graph;
  getCard(unit: Unit): CardHit | undefined;
  getCurrentUnitId(): string | undefined;
  /** Open the node: reveal in the editor and make it the dock's current function. */
  onSelect(unitId: string): void;
  onJump(unitId: string): void;
}

/** The call graph as a wide, short view in the bottom Panel. It mirrors the dock's current function. */
export class GraphPanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private unitId: string | undefined;
  private expanded = { callers: false, callees: false };
  private lastHtml = "";
  private disposables: vscode.Disposable[] = [];

  constructor(private readonly deps: GraphPanelDeps) {}

  setUnit(unitId: string | undefined): void {
    if (unitId === this.unitId) return;
    this.unitId = unitId;
    this.expanded = { callers: false, callees: false };
    this.refresh();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.disposeView();
    this.view = view;
    this.unitId ??= this.deps.getCurrentUnitId();
    view.webview.options = { enableScripts: true };
    this.disposables.push(
      view.webview.onDidReceiveMessage((raw: unknown) => this.onMessage(raw)),
      view.onDidChangeVisibility(() => view.visible && this.refresh()),
      view.onDidDispose(() => this.disposeView()),
    );
    this.refresh();
  }

  private onMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const m = raw as Record<string, unknown>;
    if (m.type === "select" && typeof m.id === "string") this.deps.onSelect(m.id);
    else if (m.type === "jump" && this.unitId) this.deps.onJump(this.unitId);
    else if (m.type === "toggle" && (m.side === "callers" || m.side === "callees")) {
      this.expanded = { ...this.expanded, [m.side]: !this.expanded[m.side] };
      this.refresh();
    }
  }

  refresh(): void {
    const view = this.view;
    if (!view || !view.visible) return;
    const graph = this.deps.getGraph();
    const html = renderGraphPanel({
      graph,
      unit: this.unitId ? graph.units.find((u) => u.id === this.unitId) : undefined,
      getCard: (u) => this.deps.getCard(u),
      expanded: this.expanded,
    });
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
  }
}
