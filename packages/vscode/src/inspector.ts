import * as vscode from "vscode";
import crypto from "node:crypto";
import path from "node:path";
import {
  buildFileGraph,
  buildSubgraph,
  computeSignals,
  scoreCriticality,
  traceFlow,
  type CardHit,
  type FileSubgraph,
  type FlowTrace,
  type Graph,
  type Subgraph,
  type Unit,
} from "../../engine/src/index.js";
import { AI_TARGET_LABELS, getConfiguredAiTarget } from "./aiRouter.js";
import {
  buildSmartFollowUpChips,
  computeFlowTreeMeta,
  esc,
  formatUnitMarkdown,
  linkifySymbols,
} from "./inspectorCore.js";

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

const ICON_SPARK = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1l1.7 4.3L14 7l-4.3 1.7L8 13l-1.7-4.3L2 7l4.3-1.7L8 1z"/></svg>`;
const ICON_COPY = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="5" y="5" width="8" height="9" rx="1.2"/><path d="M3 11V3.2A1.2 1.2 0 014.2 2H11"/></svg>`;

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

interface ViewState {
  canBack: boolean;
  canForward: boolean;
  depth: 1 | 2;
  graphMode: "unit" | "file" | "flow";
  flowDirection: "downstream" | "upstream";
  aiLabel: string;
  getCard(unit: Unit): CardHit | undefined;
}

function renderHtml(
  sub: Subgraph,
  fileSub: FileSubgraph | undefined,
  flow: FlowTrace | undefined,
  graph: Graph,
  hit: CardHit | undefined,
  state: ViewState,
): string {
  const u = sub.center;
  const crit = scoreCriticality(computeSignals(u, graph));
  const critClass = crit.level === "HIGH" ? "high" : crit.level === "MEDIUM" ? "med" : "low";
  const nonce = crypto.randomBytes(16).toString("hex");
  const sig = `(${(u.params ?? []).join(", ")})${u.returnType ? `: ${u.returnType}` : ""}`;
  const card = hit?.card;
  const stale = hit?.status === "stale";
  const linkify = (text: string) => linkifySymbols(text, graph.units, u.id);

  const relationNotes = new Map<string, string>();
  for (const r of card?.relations ?? []) {
    relationNotes.set(r.unit, r.note);
  }

  const graphHtml =
    state.graphMode === "flow" && flow
      ? renderFlowHtml(flow, state.getCard)
      : state.graphMode === "file" && fileSub
        ? renderFileGraphSvg(fileSub, state.depth)
        : renderGraphSvg(sub, graph, relationNotes, state.getCard, state.depth);

  const inputsHtml = renderInputs(u, card, sub, linkify);
  const outputsHtml = renderOutputs(u, card, linkify);
  const chips = buildSmartFollowUpChips(u, card, crit.level);
  const breadcrumbs = u.path.split(/[\\/]/).filter(Boolean).join(" / ");
  const callersCount = graph.callersOf(u.id).length;
  const calleesCount = graph.calleesOf(u.id).length;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  :root {
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-editor-foreground);
    --muted: var(--vscode-descriptionForeground);
    --panel: var(--vscode-editorWidget-background, rgba(128,128,128,0.06));
    --border: var(--vscode-panel-border, rgba(128,128,128,0.22));
    --accent: var(--vscode-button-background);
    --accent-fg: var(--vscode-button-foreground);
    --accent-hover: var(--vscode-button-hoverBackground);
    --link: var(--vscode-textLink-foreground);
    --badge-bg: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.14));
    --badge-fg: var(--vscode-foreground);
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, var(--border));
    --high: var(--vscode-charts-red, #e5534b);
    --med: var(--vscode-charts-yellow, #d29922);
    --low: var(--vscode-testing-iconPassed, #3fb950);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 0;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--fg); background: var(--bg);
    display: flex; flex-direction: column; height: 100vh;
  }
  .mono { font-family: var(--vscode-editor-font-family); }
  .num { font-variant-numeric: tabular-nums; }
  .toolbar {
    display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    padding: 8px 14px; border-bottom: 1px solid var(--border);
    background: var(--panel);
  }
  .btn {
    display: inline-flex; align-items: center; gap: 5px;
    background: var(--bg); color: var(--fg); border: 1px solid var(--border);
    border-radius: 4px; padding: 4px 9px; cursor: pointer; font-size: 11px;
  }
  .btn:hover:not(:disabled) { border-color: var(--link); }
  .btn:disabled { opacity: 0.35; cursor: default; }
  .btn.active { border-color: var(--link); color: var(--link); background: rgba(128,128,128,0.08); }
  .btn.primary { background: var(--accent); color: var(--accent-fg); border-color: transparent; }
  .btn.primary:hover { background: var(--accent-hover); }
  .spacer { flex: 1; }
  .pill {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 2px 7px; border-radius: 4px; font-size: 10px; font-weight: 700;
    letter-spacing: 0.4px; border: 1px solid var(--border);
  }
  .pill.high { color: var(--high); border-color: rgba(229, 83, 75, 0.4); background: rgba(229, 83, 75, 0.1); }
  .pill.med { color: var(--med); border-color: rgba(210, 153, 34, 0.4); background: rgba(210, 153, 34, 0.1); }
  .pill.low { color: var(--low); border-color: rgba(63, 185, 80, 0.4); background: rgba(63, 185, 80, 0.1); }
  .pill.stale { color: var(--med); border-color: rgba(210, 153, 34, 0.45); background: rgba(210, 153, 34, 0.12); }
  .pill.fresh { color: var(--low); border-color: rgba(63, 185, 80, 0.35); background: rgba(63, 185, 80, 0.08); }
  .scroll { flex: 1; overflow-y: auto; padding: 14px 16px 20px; display: flex; flex-direction: column; gap: 14px; }
  .loc-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .loc { color: var(--muted); cursor: pointer; font-size: 11px; text-decoration: none; }
  .loc:hover { color: var(--link); text-decoration: underline; }
  .meta-strip { font-size: 11px; color: var(--muted); }
  .header h1 { margin: 4px 0 0; font-size: 17px; font-weight: 600; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .sig-block {
    margin-top: 6px; padding: 6px 9px; border-radius: 4px;
    background: var(--badge-bg); border: 1px solid var(--border);
    font-size: 12px; color: var(--fg); overflow-x: auto; white-space: nowrap;
  }
  .dec-row { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 5px; }
  .tag {
    display: inline-block; font-size: 10px; padding: 1px 6px; border-radius: 3px;
    background: var(--badge-bg); color: var(--muted); border: 1px solid var(--border);
  }
  .summary { margin: 10px 0 0; font-size: 13.5px; line-height: 1.55; }
  .effects-row { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 8px; }
  .effect-pill {
    font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 3px;
    background: var(--badge-bg); color: var(--fg); border: 1px solid var(--border);
  }
  .section {
    background: var(--panel); border: 1px solid var(--border);
    border-radius: 6px; padding: 11px 13px;
  }
  .section-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    margin-bottom: 9px; font-size: 10px; text-transform: uppercase;
    letter-spacing: 0.07em; color: var(--muted); font-weight: 700;
  }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; }
  .graph-viewport {
    position: relative; overflow: hidden; border: 1px solid var(--border);
    border-radius: 4px; background: var(--bg); min-height: 180px; max-height: 460px;
    cursor: grab; user-select: none;
  }
  .graph-viewport.dragging { cursor: grabbing; }
  .graph-stage { transform-origin: 0 0; display: inline-block; }
  .graph-tooltip {
    position: absolute; left: 8px; bottom: 8px; max-width: 75%;
    padding: 5px 8px; border-radius: 4px; font-size: 11px; line-height: 1.35;
    background: var(--panel); border: 1px solid var(--border); color: var(--fg);
    pointer-events: none; opacity: 0; transition: opacity 0.12s;
  }
  .graph-tooltip.show { opacity: 1; }
  .node { cursor: pointer; transition: opacity 0.12s; }
  .node rect.card-bg { fill: var(--panel); stroke: var(--border); stroke-width: 1; rx: 5; }
  .node.center rect.card-bg { stroke: var(--link); stroke-width: 1.8; }
  .node:hover rect.card-bg, .node.hl rect.card-bg { stroke: var(--link); }
  .node.dim { opacity: 0.25; }
  .node text { fill: var(--fg); font-family: var(--vscode-font-family); }
  .node .sub { fill: var(--muted); font-size: 10px; }
  .edge { fill: none; stroke: var(--border); stroke-width: 1.4; transition: opacity 0.12s, stroke 0.12s; }
  .edge.hl { stroke: var(--link); stroke-width: 2; }
  .edge.dim { opacity: 0.18; }
  .io-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 6px; }
  .io-item { padding: 6px 8px; border-radius: 4px; background: var(--bg); border: 1px solid var(--border); font-size: 12px; }
  .io-item code { font-family: var(--vscode-editor-font-family); font-weight: 600; }
  .io-src { color: var(--muted); font-size: 11px; margin-left: 6px; }
  .bullets { margin: 0; padding-left: 18px; line-height: 1.5; font-size: 12.5px; }
  .rel-btn, .sym-link {
    background: none; border: none; padding: 0; color: var(--link);
    cursor: pointer; font-family: var(--vscode-editor-font-family); font-size: inherit; text-align: left;
  }
  .rel-btn:hover, .sym-link:hover { text-decoration: underline; }
  .gotcha-box { border-left: 3px solid var(--med); }
  .stale-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 7px 11px; border-radius: 5px;
    border: 1px solid rgba(210, 153, 34, 0.45); background: rgba(210, 153, 34, 0.1);
    font-size: 12px;
  }
  details.section summary { cursor: pointer; list-style: none; margin-bottom: 0; }
  details.section[open] summary { margin-bottom: 9px; }
  .flow-toolbar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; gap: 8px; flex-wrap: wrap; }
  .flow-step {
    padding: 6px 9px; border-left: 2px solid var(--border); margin-bottom: 5px;
    background: var(--bg); border-radius: 0 4px 4px 0;
  }
  .flow-step.hidden { display: none; }
  .flow-step:hover { border-left-color: var(--link); }
  .flow-toggle { background: none; border: none; color: var(--muted); cursor: pointer; font-size: 11px; width: 16px; padding: 0; }
  .flow-jump { background: none; border: none; color: var(--muted); cursor: pointer; font-size: 11px; padding: 1px 4px; border-radius: 3px; }
  .flow-jump:hover { color: var(--fg); background: rgba(128,128,128,0.16); }
  .empty { font-size: 12px; color: var(--muted); padding: 8px 0; }
  .talk {
    border-top: 1px solid var(--border); background: var(--panel);
    padding: 9px 14px; display: flex; flex-direction: column; gap: 7px;
  }
  .chips { display: flex; gap: 5px; flex-wrap: wrap; }
  .chip {
    background: var(--bg); color: var(--muted); border: 1px solid var(--border);
    border-radius: 4px; padding: 3px 8px; font-size: 11px; cursor: pointer;
  }
  .chip:hover { color: var(--fg); border-color: var(--link); }
  .talk-row { display: flex; gap: 7px; }
  .talk-row input {
    flex: 1; background: var(--input-bg); color: var(--input-fg);
    border: 1px solid var(--input-border); border-radius: 4px; padding: 5px 9px; font-size: 12px;
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button class="btn" id="back" ${state.canBack ? "" : "disabled"} title="Back">←</button>
    <button class="btn" id="forward" ${state.canForward ? "" : "disabled"} title="Forward">→</button>
    <span class="pill ${critClass} num">${crit.level} · ${crit.score}</span>
    ${stale ? `<span class="pill stale">STALE</span>` : card ? `<span class="pill fresh">FRESH</span>` : ""}
    <span class="spacer"></span>
    <button class="btn" id="copyMd" title="Copy unit summary as Markdown">${ICON_COPY} Copy MD</button>
    <button class="btn" id="paste">Paste AI</button>
    <button class="btn primary" id="ask">${ICON_SPARK} ${card ? (stale ? "Re-ask AI" : "Refresh AI") : "Ask AI"}</button>
  </div>

  <div class="scroll">
    <div class="header">
      <div class="loc-row">
        <a class="loc mono" id="jump">${esc(breadcrumbs)}:${u.startLine + 1}</a>
        <span class="meta-strip num">${callersCount} callers · ${calleesCount} callees · ${u.endLine - u.startLine + 1} lines</span>
      </div>
      <h1>
        <span class="mono">${esc(u.qualifiedName)}</span>
        <span class="tag">${esc(u.kind)}</span>
      </h1>
      <div class="sig-block mono">${esc(u.name)}${esc(sig)}</div>
      ${
        u.decorators?.length
          ? `<div class="dec-row">${u.decorators.map((d) => `<span class="tag mono">${esc(d)}</span>`).join("")}</div>`
          : ""
      }
      ${
        card
          ? `<p class="summary">${linkify(card.summary)}</p>`
          : `<p class="summary" style="color:var(--muted)">No AI card saved yet. Click <strong>Ask AI</strong> to generate one, or explore the interactive graph below.</p>`
      }
      ${
        card?.effects?.length
          ? `<div class="effects-row">${card.effects.map((e) => `<span class="effect-pill">${esc(e)}</span>`).join("")}</div>`
          : ""
      }
    </div>

    ${
      stale
        ? `<div class="stale-banner"><span>Code changed since this explanation was saved.</span><button class="btn primary" id="reask">Re-ask AI</button></div>`
        : ""
    }

    <div class="section">
      <div class="section-head">
        <span>${state.graphMode === "flow" ? "Execution Flow" : state.graphMode === "file" ? "File Dependency Graph" : "Call & Reference Graph"}</span>
        <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">
          <button class="btn ${state.graphMode === "unit" ? "active" : ""}" id="modeUnit">Unit</button>
          <button class="btn ${state.graphMode === "file" ? "active" : ""}" id="modeFile">File</button>
          <button class="btn ${state.graphMode === "flow" ? "active" : ""}" id="modeFlow">Flow</button>
          ${
            state.graphMode === "flow"
              ? `<button class="btn ${state.flowDirection === "downstream" ? "active" : ""}" id="flowDown">Downstream</button>
                 <button class="btn ${state.flowDirection === "upstream" ? "active" : ""}" id="flowUp">Upstream</button>`
              : `<button class="btn ${state.depth === 1 ? "active" : ""}" id="depth1">1-hop</button>
                 <button class="btn ${state.depth === 2 ? "active" : ""}" id="depth2">2-hop</button>
                 <button class="btn" id="zoomOut" title="Zoom out">−</button>
                 <button class="btn" id="zoomFit" title="Fit graph">Fit</button>
                 <button class="btn" id="zoomIn" title="Zoom in">+</button>`
          }
        </div>
      </div>
      ${
        state.graphMode === "flow"
          ? `<div>${graphHtml}</div>`
          : `<div class="graph-viewport" id="graphViewport">
               <div class="graph-stage" id="graphStage">${graphHtml}</div>
               <div class="graph-tooltip" id="graphTooltip"></div>
             </div>`
      }
    </div>

    <div class="grid2">
      <div class="section">
        <div class="section-head"><span>Fed From (Inputs)</span></div>
        ${inputsHtml}
      </div>
      <div class="section">
        <div class="section-head"><span>Outputs &amp; Side Effects</span></div>
        ${outputsHtml}
      </div>
    </div>

    ${
      card
        ? `${
            card.gotchas.length
              ? `<div class="section gotcha-box">
                  <div class="section-head"><span>Gotchas &amp; Risks</span></div>
                  <ul class="bullets">${card.gotchas.map((g) => `<li>${linkify(g)}</li>`).join("")}</ul>
                </div>`
              : ""
          }
          <details class="section" open>
            <summary class="section-head"><span>Purpose &amp; Problem Solved</span></summary>
            <div class="grid2">
              <div>
                <div class="meta-strip" style="margin-bottom:4px;font-weight:600">Purpose</div>
                <div style="font-size:12.5px;line-height:1.5">${linkify(card.purpose)}</div>
              </div>
              <div>
                <div class="meta-strip" style="margin-bottom:4px;font-weight:600">Problem Solved</div>
                <div style="font-size:12.5px;line-height:1.5">${linkify(card.problemSolved)}</div>
              </div>
            </div>
          </details>
          <details class="section">
            <summary class="section-head"><span>Criticality Reasoning</span><span class="num">Confidence ${Math.round(card.confidence * 100)}%</span></summary>
            <div style="font-size:12.5px;line-height:1.5">${linkify(card.criticalityReason)}</div>
          </details>
          ${
            card.relations.length
              ? `<details class="section" open>
                  <summary class="section-head"><span>Relation Notes (${card.relations.length})</span></summary>
                  <ul class="bullets">
                    ${card.relations
                      .map(
                        (r) =>
                          `<li>${r.role === "calls" ? "calls" : "called by"} <button class="rel-btn" data-unit="${esc(r.unit)}">${esc(r.unit)}</button>: ${linkify(r.note)}</li>`,
                      )
                      .join("")}
                  </ul>
                </details>`
              : ""
          }`
        : ""
    }
  </div>

  <div class="talk">
    <div class="chips">
      ${chips.map((c) => `<button class="chip" data-q="${esc(c.question)}">${esc(c.label)}</button>`).join("")}
    </div>
    <form class="talk-row" id="talkForm">
      <input id="question" type="text" placeholder="Ask ${esc(state.aiLabel)} about ${esc(u.name)}..." />
      <button class="btn primary" type="submit">Ask ${esc(state.aiLabel)}</button>
    </form>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
    bind("back", () => vscode.postMessage({ type: "back" }));
    bind("forward", () => vscode.postMessage({ type: "forward" }));
    bind("jump", () => vscode.postMessage({ type: "jump" }));
    bind("copyMd", () => vscode.postMessage({ type: "copyMarkdown" }));
    bind("ask", () => vscode.postMessage({ type: "ask" }));
    bind("reask", () => vscode.postMessage({ type: "ask" }));
    bind("paste", () => vscode.postMessage({ type: "paste" }));
    bind("modeUnit", () => vscode.postMessage({ type: "setGraphMode", mode: "unit" }));
    bind("modeFile", () => vscode.postMessage({ type: "setGraphMode", mode: "file" }));
    bind("modeFlow", () => vscode.postMessage({ type: "setGraphMode", mode: "flow" }));
    bind("flowDown", () => vscode.postMessage({ type: "setFlowDirection", direction: "downstream" }));
    bind("flowUp", () => vscode.postMessage({ type: "setFlowDirection", direction: "upstream" }));
    bind("explainMissingFlow", () => vscode.postMessage({ type: "explainMissingFlow" }));
    bind("depth1", () => vscode.postMessage({ type: "setDepth", depth: 1 }));
    bind("depth2", () => vscode.postMessage({ type: "setDepth", depth: 2 }));
    document.addEventListener("keydown", (e) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); vscode.postMessage({ type: "back" }); }
      else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); vscode.postMessage({ type: "forward" }); }
      else if (e.key === "/" && !typing) { e.preventDefault(); document.getElementById("question")?.focus(); }
    });

    // Interactive SVG pan, zoom, hover-highlight, and tooltip
    const viewport = document.getElementById("graphViewport");
    const stage = document.getElementById("graphStage");
    const tooltip = document.getElementById("graphTooltip");
    if (viewport && stage) {
      let scale = 1, panX = 0, panY = 0, dragging = false, moved = false, startX = 0, startY = 0;
      const applyTransform = () => {
        stage.style.transform = "translate(" + panX + "px," + panY + "px) scale(" + scale + ")";
      };
      const fitGraph = () => {
        const svg = stage.querySelector("svg");
        if (!svg) return;
        const vw = viewport.clientWidth - 16;
        const vh = viewport.clientHeight - 16;
        const sw = svg.getAttribute("width") ? Number(svg.getAttribute("width")) : svg.clientWidth;
        const sh = svg.getAttribute("height") ? Number(svg.getAttribute("height")) : svg.clientHeight;
        if (sw > 0 && sh > 0) {
          scale = Math.min(1, Math.max(0.35, Math.min(vw / sw, vh / sh)));
          panX = Math.max(8, (viewport.clientWidth - sw * scale) / 2);
          panY = Math.max(8, (viewport.clientHeight - sh * scale) / 2);
          applyTransform();
        }
      };
      fitGraph();
      bind("zoomIn", () => { scale = Math.min(2, scale + 0.15); applyTransform(); });
      bind("zoomOut", () => { scale = Math.max(0.3, scale - 0.15); applyTransform(); });
      bind("zoomFit", fitGraph);

      viewport.addEventListener("wheel", (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        scale = Math.min(2, Math.max(0.3, scale + (e.deltaY < 0 ? 0.1 : -0.1)));
        applyTransform();
      }, { passive: false });

      viewport.addEventListener("mousedown", (e) => {
        if (e.target.closest(".node")) return;
        dragging = true; moved = false; startX = e.clientX - panX; startY = e.clientY - panY;
        viewport.classList.add("dragging");
      });
      window.addEventListener("mousemove", (e) => {
        if (!dragging) return;
        moved = true;
        panX = e.clientX - startX;
        panY = e.clientY - startY;
        applyTransform();
      });
      window.addEventListener("mouseup", () => {
        dragging = false;
        viewport.classList.remove("dragging");
      });

      const allNodes = stage.querySelectorAll(".node");
      const allEdges = stage.querySelectorAll(".edge");
      allNodes.forEach((node) => {
        const nid = node.getAttribute("data-unit") || node.getAttribute("data-file");
        node.addEventListener("mouseenter", () => {
          const tip = node.getAttribute("data-tip");
          if (tooltip && tip) { tooltip.textContent = tip; tooltip.classList.add("show"); }
          const connected = new Set([nid]);
          allEdges.forEach((edge) => {
            const from = edge.getAttribute("data-from");
            const to = edge.getAttribute("data-to");
            const hit = from === nid || to === nid;
            edge.classList.toggle("hl", hit);
            edge.classList.toggle("dim", !hit);
            if (hit) { connected.add(from); connected.add(to); }
          });
          allNodes.forEach((n) => {
            const id = n.getAttribute("data-unit") || n.getAttribute("data-file");
            n.classList.toggle("hl", connected.has(id));
            n.classList.toggle("dim", !connected.has(id));
          });
        });
        node.addEventListener("mouseleave", () => {
          tooltip?.classList.remove("show");
          allEdges.forEach((e) => { e.classList.remove("hl", "dim"); });
          allNodes.forEach((n) => { n.classList.remove("hl", "dim"); });
        });
      });
    }

    // Flow collapse & effects-only filter
    const collapsed = new Set();
    let effectsOnly = false;
    const flowSteps = Array.from(document.querySelectorAll(".flow-step"));
    const applyFlowVisibility = () => {
      let hideBelowDepth = null;
      flowSteps.forEach((el) => {
        const depth = Number(el.getAttribute("data-depth") || "0");
        const idx = el.getAttribute("data-idx");
        if (hideBelowDepth !== null && depth > hideBelowDepth) {
          el.classList.add("hidden");
          return;
        }
        hideBelowDepth = collapsed.has(idx) ? depth : null;
        const hasEff = el.getAttribute("data-has-eff") === "1";
        const isWarn = el.getAttribute("data-warn") === "1";
        el.classList.toggle("hidden", effectsOnly && depth > 0 && !hasEff && !isWarn);
      });
    };
    document.querySelectorAll(".flow-toggle").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = btn.getAttribute("data-idx");
        if (collapsed.has(idx)) { collapsed.delete(idx); btn.textContent = "▾"; }
        else { collapsed.add(idx); btn.textContent = "▸"; }
        applyFlowVisibility();
      });
    });
    const effBtn = document.getElementById("flowEffectsOnly");
    if (effBtn) {
      effBtn.addEventListener("click", () => {
        effectsOnly = !effectsOnly;
        effBtn.classList.toggle("active", effectsOnly);
        applyFlowVisibility();
      });
    }

    document.querySelectorAll("[data-unit]").forEach((el) => {
      el.addEventListener("click", () => vscode.postMessage({ type: "selectUnit", unitId: el.getAttribute("data-unit") }));
    });
    document.querySelectorAll("[data-unit-id]").forEach((el) => {
      el.addEventListener("click", () => vscode.postMessage({ type: "selectUnit", unitId: el.getAttribute("data-unit-id") }));
    });
    document.querySelectorAll("[data-jump-unit]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: "jumpUnit", unitId: el.getAttribute("data-jump-unit") });
      });
    });
    document.querySelectorAll("[data-file]").forEach((el) => {
      el.addEventListener("click", () => vscode.postMessage({ type: "selectFile", path: el.getAttribute("data-file") }));
    });
    document.querySelectorAll("[data-q]").forEach((el) => {
      el.addEventListener("click", () => vscode.postMessage({ type: "followUp", question: el.getAttribute("data-q") }));
    });
    document.getElementById("talkForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const input = document.getElementById("question");
      const q = input.value.trim();
      if (!q) return;
      vscode.postMessage({ type: "followUp", question: q });
      input.value = "";
    });
  </script>
</body>
</html>`;
}

function renderInputs(
  u: Unit,
  card: CardHit["card"] | undefined,
  sub: Subgraph,
  linkify: (text: string) => string,
): string {
  const items: string[] = [];
  if (card?.inputs?.length) {
    for (const inp of card.inputs) {
      items.push(
        `<li class="io-item"><code>${esc(inp.name)}</code><span class="io-src">from ${linkify(inp.source)}</span><div style="margin-top:3px">${linkify(inp.note)}</div></li>`,
      );
    }
  } else if (u.params?.length) {
    const callerNames = sub.callers.filter((c) => c.hop === 1).map((c) => c.unit.name);
    const srcLabel = callerNames.length ? `called by ${callerNames.slice(0, 4).join(", ")}${callerNames.length > 4 ? ` +${callerNames.length - 4}` : ""}` : "entry / direct call";
    for (const p of u.params) {
      items.push(`<li class="io-item"><code>${esc(p)}</code><span class="io-src">${esc(srcLabel)}</span></li>`);
    }
  }
  if (!items.length) {
    return `<div class="empty">No parameters${sub.callers.length ? `; triggered by ${sub.callers.length} caller(s)` : ""}.</div>`;
  }
  return `<ul class="io-list">${items.join("")}</ul>`;
}

function renderOutputs(
  u: Unit,
  card: CardHit["card"] | undefined,
  linkify: (text: string) => string,
): string {
  const parts: string[] = [];
  if (card?.outputs) {
    parts.push(
      `<div class="io-item"><code>${esc(card.outputs.type || "return")}</code><div style="margin-top:3px">${linkify(card.outputs.description)}</div></div>`,
    );
  } else if (u.returnType) {
    parts.push(`<div class="io-item"><code>${esc(u.returnType)}</code><span class="io-src">AST return type</span></div>`);
  }
  if (card?.sideEffects.length) {
    parts.push(
      `<ul class="bullets" style="margin-top:8px">${card.sideEffects.map((s) => `<li>${linkify(s)}</li>`).join("")}</ul>`,
    );
  }
  if (!parts.length) {
    return `<div class="empty">No explicit return annotation or recorded side effects.</div>`;
  }
  return parts.join("");
}

type ColRole = "caller2" | "caller1" | "center" | "callee1" | "callee2";

interface GraphNodeItem {
  id: string;
  label: string;
  sublabel: string;
  meta: string;
  tip: string;
  critColor: string;
  statusFill: string;
  statusStroke: string;
  attrName: "data-unit" | "data-file";
}

interface GraphCol {
  role: ColRole;
  label: string;
  overflow?: number;
  items: GraphNodeItem[];
}

const MAX_COL_NODES = 12;

function renderLayeredSvg(
  cols: GraphCol[],
  centerId: string,
  edges: { from: string; to: string }[],
): string {
  const nodeW = 214;
  const nodeH = 50;
  const colGap = 54;
  const rowGap = 10;
  const padX = 14;
  const padY = 28;
  const maxRows = Math.max(1, ...cols.map((c) => c.items.length));
  const width = padX * 2 + cols.length * nodeW + (cols.length - 1) * colGap;
  const height = padY + maxRows * nodeH + (maxRows - 1) * rowGap + 14;

  const posByRole = new Map<string, { x: number; y: number; ci: number }>();
  const labels: string[] = [];
  const nodes: string[] = [];

  cols.forEach((col, ci) => {
    const x = padX + ci * (nodeW + colGap);
    const labelText = col.overflow ? `${col.label} (+${col.overflow})` : col.label;
    labels.push(`<text x="${x + nodeW / 2}" y="15" text-anchor="middle" fill="var(--muted)" font-size="10" font-weight="600">${esc(labelText)}</text>`);
    const colH = col.items.length * nodeH + Math.max(0, col.items.length - 1) * rowGap;
    const startY = padY + (height - padY - 14 - colH) / 2;
    col.items.forEach((item, ri) => {
      const y = startY + ri * (nodeH + rowGap);
      posByRole.set(`${col.role}:${item.id}`, { x, y, ci });
      const isCenter = col.role === "center";
      nodes.push(
        `<g class="node ${isCenter ? "center" : ""}" ${item.attrName}="${esc(item.id)}" data-tip="${esc(item.tip)}">
          <rect class="card-bg" x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" />
          <rect x="${x}" y="${y + 4}" width="3" height="${nodeH - 8}" rx="1.5" fill="${item.critColor}" />
          <circle cx="${x + nodeW - 11}" cy="${y + 13}" r="3.5" fill="${item.statusFill}" stroke="${item.statusStroke}" stroke-width="1.4" />
          <text x="${x + 11}" y="${y + 19}" font-size="12" font-weight="${isCenter ? "700" : "600"}">${esc(truncate(item.label, 22))}</text>
          <text class="sub" x="${x + 11}" y="${y + 36}">${esc(truncate(item.sublabel, 20))}</text>
          <text class="sub" x="${x + nodeW - 9}" y="${y + 36}" text-anchor="end">${esc(item.meta)}</text>
        </g>`,
      );
    });
  });

  const findPos = (id: string, prefer: ColRole[]) => {
    for (const r of prefer) {
      const p = posByRole.get(`${r}:${id}`);
      if (p) return p;
    }
    return undefined;
  };

  const callerRoles: ColRole[] = ["caller2", "caller1", "center"];
  const calleeRoles: ColRole[] = ["center", "callee1", "callee2"];
  const edgesSvg = edges
    .map((e) => {
      const isDownstream = e.from === centerId || posByRole.has(`callee1:${e.from}`);
      const a = findPos(e.from, isDownstream ? calleeRoles : callerRoles);
      const b = findPos(e.to, isDownstream ? calleeRoles : callerRoles);
      if (!a || !b || a.ci >= b.ci) return "";
      const x1 = a.x + nodeW;
      const y1 = a.y + nodeH / 2;
      const x2 = b.x;
      const y2 = b.y + nodeH / 2;
      const mx = (x1 + x2) / 2;
      return `<path class="edge" data-from="${esc(e.from)}" data-to="${esc(e.to)}" d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" marker-end="url(#arrow)" />`;
    })
    .join("");

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--muted)" />
      </marker>
    </defs>
    ${labels.join("")}
    ${edgesSvg}
    ${nodes.join("")}
  </svg>`;
}

function capCol(role: ColRole, label: string, items: GraphNodeItem[]): GraphCol {
  if (items.length <= MAX_COL_NODES) return { role, label, items };
  return { role, label, overflow: items.length - MAX_COL_NODES, items: items.slice(0, MAX_COL_NODES) };
}

function buildFiveCols(
  depth: 1 | 2,
  labels: { in2: string; in1: string; center: string; out1: string; out2: string },
  items: { in2: GraphNodeItem[]; in1: GraphNodeItem[]; center: GraphNodeItem; out1: GraphNodeItem[]; out2: GraphNodeItem[] },
): GraphCol[] {
  const cols: GraphCol[] = [];
  if (depth === 2 && items.in2.length) cols.push(capCol("caller2", labels.in2, items.in2));
  cols.push(capCol("caller1", labels.in1, items.in1));
  cols.push({ role: "center", label: labels.center, items: [items.center] });
  cols.push(capCol("callee1", labels.out1, items.out1));
  if (depth === 2 && items.out2.length) cols.push(capCol("callee2", labels.out2, items.out2));
  return cols;
}

function renderGraphSvg(
  sub: Subgraph,
  graph: Graph,
  notes: Map<string, string>,
  getCard: (u: Unit) => CardHit | undefined,
  depth: 1 | 2,
): string {
  const toItem = (unit: Unit): GraphNodeItem => {
    const crit = scoreCriticality(computeSignals(unit, graph));
    const critColor = crit.level === "HIGH" ? "var(--high)" : crit.level === "MEDIUM" ? "var(--med)" : "var(--low)";
    const hit = getCard(unit);
    const statusFill = hit ? (hit.status === "stale" ? "var(--med)" : "var(--low)") : "none";
    const statusStroke = hit ? statusFill : "var(--muted)";
    const file = path.basename(unit.path);
    const note = notes.get(unit.id);
    const summary = hit?.card.summary ?? note ?? "Unexplained";
    return {
      id: unit.id,
      label: unit.name,
      sublabel: `${file}:${unit.startLine + 1}`,
      meta: `${graph.callersOf(unit.id).length}← ${graph.calleesOf(unit.id).length}→`,
      tip: `${unit.qualifiedName} — ${summary}`,
      critColor,
      statusFill,
      statusStroke,
      attrName: "data-unit",
    };
  };

  const cols = buildFiveCols(
    depth,
    { in2: "2-hop callers", in1: "Callers", center: "Current", out1: "Callees", out2: "2-hop callees" },
    {
      in2: sub.callers.filter((c) => c.hop === 2).map((c) => toItem(c.unit)),
      in1: sub.callers.filter((c) => c.hop === 1).map((c) => toItem(c.unit)),
      center: toItem(sub.center),
      out1: sub.callees.filter((c) => c.hop === 1).map((c) => toItem(c.unit)),
      out2: sub.callees.filter((c) => c.hop === 2).map((c) => toItem(c.unit)),
    },
  );
  return renderLayeredSvg(cols, sub.center.id, sub.edges);
}

function renderFileGraphSvg(fileSub: FileSubgraph, depth: 1 | 2): string {
  const toItem = (file: string, unitCount: number, isCenter = false): GraphNodeItem => ({
    id: file,
    label: path.basename(file),
    sublabel: path.dirname(file),
    meta: `${unitCount}u`,
    tip: file,
    critColor: isCenter ? "var(--link)" : "var(--low)",
    statusFill: isCenter ? "var(--link)" : "none",
    statusStroke: isCenter ? "var(--link)" : "var(--muted)",
    attrName: "data-file",
  });

  const cols = buildFiveCols(
    depth,
    { in2: "2-hop files in", in1: "Files in", center: "Current file", out1: "Files out", out2: "2-hop files out" },
    {
      in2: fileSub.fedFrom.filter((f) => f.hop === 2).map((f) => toItem(f.file, f.unitCount)),
      in1: fileSub.fedFrom.filter((f) => f.hop === 1).map((f) => toItem(f.file, f.unitCount)),
      center: toItem(fileSub.center, fileSub.unitCount, true),
      out1: fileSub.feedsInto.filter((f) => f.hop === 1).map((f) => toItem(f.file, f.unitCount)),
      out2: fileSub.feedsInto.filter((f) => f.hop === 2).map((f) => toItem(f.file, f.unitCount)),
    },
  );
  return renderLayeredSvg(cols, fileSub.center, fileSub.edges);
}

function renderFlowHtml(flow: FlowTrace, getCard: (u: Unit) => CardHit | undefined): string {
  const uniqueUnits = new Map<string, Unit>();
  for (const step of flow.steps) uniqueUnits.set(step.unit.id, step.unit);
  const missingCount = [...uniqueUnits.values()].filter((u) => {
    const hit = getCard(u);
    return !hit || hit.status === "stale";
  }).length;

  const meta = computeFlowTreeMeta(flow.steps);

  const header = `<div class="flow-toolbar">
    <span class="meta-strip num">${flow.steps.length} step${flow.steps.length === 1 ? "" : "s"} (${flow.direction})${flow.truncated ? " · capped at 30" : ""}</span>
    <div style="display:flex;gap:6px;align-items:center">
      <button class="btn" id="flowEffectsOnly" title="Show only steps with effects, warnings, or missing cards">Effects &amp; Warnings</button>
      ${
        missingCount > 0
          ? `<button class="btn primary" id="explainMissingFlow">Explain Missing (${missingCount})</button>`
          : `<span style="font-size:11px;color:var(--low)">All steps explained</span>`
      }
    </div>
  </div>`;

  const rows = flow.steps
    .map((step, i) => {
      const hit = getCard(step.unit);
      const card = hit?.card;
      const stale = hit?.status === "stale";
      const hasEff = (card?.effects?.length ?? 0) > 0;
      const isWarn = !hit || stale || step.cycle;
      const effects = (card?.effects ?? []).slice(0, 3).map((e) => `<span class="tag">${esc(e)}</span>`).join("");
      const status = !hit
        ? `<span class="tag">unexplained</span>`
        : stale
          ? `<span class="tag" style="color:var(--med)">stale</span>`
          : "";
      const cycleBadge = step.cycle ? `<span class="tag" style="color:var(--high)">cycle</span>` : "";
      const toggle = meta[i]!.hasChildren
        ? `<button class="flow-toggle" data-idx="${i}" title="Collapse/expand branch">▾</button>`
        : `<span style="width:16px;display:inline-block"></span>`;
      const summary = card
        ? `<div style="font-size:11.5px;color:var(--muted);margin-top:2px;margin-left:34px">${esc(card.summary)}</div>`
        : "";
      return `<div class="flow-step" data-idx="${i}" data-depth="${step.depth}" data-has-eff="${hasEff ? "1" : "0"}" data-warn="${isWarn ? "1" : "0"}" style="margin-left:${step.depth * 18}px">
        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
          ${toggle}
          <span class="num" style="font-size:10px;color:var(--muted);min-width:16px">${i + 1}.</span>
          <button class="rel-btn" data-unit-id="${esc(step.unit.id)}">${esc(step.unit.qualifiedName)}</button>
          <span class="meta-strip">${esc(path.basename(step.unit.path))}:${step.unit.startLine + 1}</span>
          <button class="flow-jump" data-jump-unit="${esc(step.unit.id)}" title="Jump to source without leaving flow">↗</button>
          ${cycleBadge}${status}${effects}
        </div>
        ${summary}
      </div>`;
    })
    .join("");

  return `<div style="padding:2px">${header}${rows || '<div class="empty">No flow steps found.</div>'}</div>`;
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}
