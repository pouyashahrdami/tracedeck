import * as vscode from "vscode";
import {
  buildSubgraph,
  traceFlow,
  type CardHit,
  type Graph,
  type Unit,
} from "../../engine/src/index.js";
import { AI_TARGET_LABELS, getConfiguredAiTarget } from "./aiRouter.js";
import {
  formatUnitMarkdown,
  sameHtml,
} from "./inspectorCore.js";
import { renderHtml } from "./inspectorView.js";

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
  | { type: "jump" }
  | { type: "back" }
  | { type: "forward" }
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

  open(unitId: string, pushHistory = true) {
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
          case "jump":
            this.jumpTo(current);
            break;
          case "back":
            this.stepHistory(-1);
            break;
          case "forward":
            this.stepHistory(1);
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
    const unit = graph.units.find((u) => u.id === this.currentUnitId);
    if (!unit) return;
    this.panel.title = `TraceDeck: ${unit.name}`;
    const next = renderHtml(
      unit,
      graph,
      this.cb.getCard(unit),
      {
        canBack: this.cursor > 0,
        canForward: this.cursor < this.history.length - 1,
        flowDirection: this.flowDirection,
        aiLabel: AI_TARGET_LABELS[getConfiguredAiTarget()],
        getCard: (u) => this.cb.getCard(u),
      },
    );
    if (!sameHtml(this.panel.webview.html, next)) this.panel.webview.html = next;
  }

  dispose() {
    this.panel?.dispose();
  }
}
