import * as vscode from "vscode";
import path from "node:path";
import {
  buildFileGraph,
  buildSubgraph,
  traceFlow,
  type CardHit,
  type Graph,
  type Unit,
} from "../../engine/src/index.js";
import { AI_TARGET_LABELS, getConfiguredAiTarget } from "./aiRouter.js";
import {
  formatUnitMarkdown,
} from "./inspectorCore.js";
import { renderHtml, type ViewState } from "./inspectorView.js";

export interface InspectorCallbacks {
  getGraph(): Graph;
  getCard(unit: Unit): CardHit | undefined;
  onAsk(unitId: string): void;
  onPaste(unitId: string): void;
  onFollowUp(unitId: string, question: string): void;
  onJump(unit: Unit): void;
  onExplainMissing?(unitIds: string[]): void;
}

export type WebviewMessage =
  | { type: "selectUnit"; unitId: string }
  | { type: "jumpUnit"; unitId: string }
  | { type: "selectFile"; path: string }
  | { type: "jump" }
  | { type: "back" }
  | { type: "forward" }
  | { type: "setDepth"; depth: 1 | 2 }
  | { type: "setGraphMode"; mode: "unit" | "file" | "flow" }
  | { type: "setFlowDirection"; direction: "downstream" | "upstream" }
  | { type: "explainMissingFlow" }
  | { type: "copyMarkdown" }
  | { type: "ask" }
  | { type: "paste" }
  | { type: "followUp"; question: string };


export class InspectorController implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private history: string[] = [];
  private cursor = -1;
  private depth: 1 | 2 = 1;
  private graphMode: "unit" | "file" | "flow" = "unit";
  private flowDirection: "downstream" | "upstream" = "downstream";

  constructor(private readonly cb: InspectorCallbacks) {}

  get currentUnitId(): string | undefined {
    return this.cursor >= 0 ? this.history[this.cursor] : undefined;
  }

  private jumpTo(unitId: string | undefined) {
    if (!unitId) return;
    const target = this.cb.getGraph().units.find((u) => u.id === unitId);
    if (target) this.cb.onJump(target);
  }

  private stepHistory(delta: -1 | 1) {
    const next = this.cursor + delta;
    if (next < 0 || next >= this.history.length) return;
    this.cursor = next;
    this.jumpTo(this.history[this.cursor]);
    this.refresh();
  }

  open(unitId: string, pushHistory = true, mode?: "unit" | "file" | "flow") {
    if (mode) this.graphMode = mode;
    if (pushHistory && this.currentUnitId !== unitId) {
      this.history = this.history.slice(0, this.cursor + 1);
      this.history.push(unitId);
      this.cursor = this.history.length - 1;
    }
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        "tracedeck.inspector",
        "TraceDeck Inspector",
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
        { enableScripts: true, retainContextWhenHidden: true },
      );
      this.panel.onDidDispose(() => {
        this.panel = undefined;
      });
      this.panel.webview.onDidReceiveMessage(async (msg: WebviewMessage) => {
        const current = this.currentUnitId;
        switch (msg.type) {
          case "selectUnit":
            this.jumpTo(msg.unitId);
            this.open(msg.unitId, true);
            break;
          case "jumpUnit":
            this.jumpTo(msg.unitId);
            break;
          case "selectFile": {
            const allUnits = this.cb.getGraph().units;
            const target =
              allUnits.find((u) => u.path === msg.path && u.kind !== "class") ??
              allUnits.find((u) => u.path === msg.path);
            if (target) {
              this.jumpTo(target.id);
              this.open(target.id, true);
            }
            break;
          }
          case "jump":
            this.jumpTo(current);
            break;
          case "back":
            this.stepHistory(-1);
            break;
          case "forward":
            this.stepHistory(1);
            break;
          case "setDepth":
            this.depth = msg.depth === 2 ? 2 : 1;
            this.refresh();
            break;
          case "setGraphMode":
            this.graphMode = msg.mode === "file" ? "file" : msg.mode === "flow" ? "flow" : "unit";
            this.refresh();
            break;
          case "setFlowDirection":
            this.flowDirection = msg.direction === "upstream" ? "upstream" : "downstream";
            this.refresh();
            break;
          case "explainMissingFlow":
            if (current && this.cb.onExplainMissing) {
              const graph = this.cb.getGraph();
              const flow = traceFlow(graph, current, { direction: this.flowDirection });
              const missing = [...new Set(flow.steps.map((s) => s.unit))]
                .filter((u) => {
                  const hit = this.cb.getCard(u);
                  return !hit || hit.status === "stale";
                })
                .map((u) => u.id);
              if (missing.length > 0) this.cb.onExplainMissing(missing);
            }
            break;
          case "copyMarkdown":
            if (current) {
              const graph = this.cb.getGraph();
              const sub = buildSubgraph(current, graph, 1);
              if (sub) {
                const card = this.cb.getCard(sub.center)?.card;
                const md = formatUnitMarkdown(
                  sub.center,
                  card,
                  graph.callersOf(sub.center.id),
                  graph.calleesOf(sub.center.id),
                );
                await vscode.env.clipboard.writeText(md);
                void vscode.window.setStatusBarMessage("TraceDeck: Copied unit summary as Markdown", 2500);
              }
            }
            break;
          case "ask":
            if (current) this.cb.onAsk(current);
            break;
          case "paste":
            if (current) this.cb.onPaste(current);
            break;
          case "followUp":
            if (current && msg.question.trim()) this.cb.onFollowUp(current, msg.question.trim());
            break;
        }
      });
    } else {
      this.panel.reveal(vscode.ViewColumn.Beside, false);
    }
    this.refresh();
  }

  refresh() {
    if (!this.panel || !this.currentUnitId) return;
    const graph = this.cb.getGraph();
    const sub = buildSubgraph(this.currentUnitId, graph, this.depth);
    if (!sub) return;
    const fileSub = this.graphMode === "file" ? buildFileGraph(sub.center.path, graph, this.depth) : undefined;
    const flow = this.graphMode === "flow" ? traceFlow(graph, this.currentUnitId, { direction: this.flowDirection }) : undefined;
    const hit = this.cb.getCard(sub.center);
    this.panel.title = `TraceDeck: ${sub.center.name}`;
    this.panel.webview.html = renderHtml(sub, fileSub, flow, graph, hit, {
      canBack: this.cursor > 0,
      canForward: this.cursor < this.history.length - 1,
      depth: this.depth,
      graphMode: this.graphMode,
      flowDirection: this.flowDirection,
      aiLabel: AI_TARGET_LABELS[getConfiguredAiTarget()],
      getCard: (u) => this.cb.getCard(u),
    });
  }

  dispose() {
    this.panel?.dispose();
  }
}
