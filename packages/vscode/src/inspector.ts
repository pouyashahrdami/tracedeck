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
import { esc, linkifySymbols } from "./inspectorCore.js";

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
  | { type: "selectFile"; path: string }
  | { type: "jump" }
  | { type: "back" }
  | { type: "forward" }
  | { type: "setDepth"; depth: 1 | 2 }
  | { type: "setGraphMode"; mode: "unit" | "file" | "flow" }
  | { type: "setFlowDirection"; direction: "downstream" | "upstream" }
  | { type: "explainMissingFlow" }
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
        "codeatlas.inspector",
        "CodeAtlas Inspector",
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
        { enableScripts: true, retainContextWhenHidden: true },
      );
      this.panel.onDidDispose(() => {
        this.panel = undefined;
      });
      this.panel.webview.onDidReceiveMessage((msg: WebviewMessage) => {
        const current = this.currentUnitId;
        switch (msg.type) {
          case "selectUnit":
            this.jumpTo(msg.unitId);
            this.open(msg.unitId, true);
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
    this.panel.title = `CodeAtlas: ${sub.center.name}`;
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
        : renderGraphSvg(sub, graph, relationNotes, state.depth);

  const inputsHtml = renderInputs(u, card, sub, linkify);
  const outputsHtml = renderOutputs(u, card, linkify);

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
    --panel: var(--vscode-editorWidget-background, rgba(128,128,128,0.08));
    --border: var(--vscode-widget-border, rgba(128,128,128,0.25));
    --accent: var(--vscode-button-background);
    --accent-fg: var(--vscode-button-foreground);
    --accent-hover: var(--vscode-button-hoverBackground);
    --link: var(--vscode-textLink-foreground);
    --badge-bg: var(--vscode-badge-background);
    --badge-fg: var(--vscode-badge-foreground);
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, var(--border));
    --high: var(--vscode-charts-red, #e5534b);
    --med: var(--vscode-charts-yellow, #d29922);
    --low: var(--vscode-charts-green, #3fb950);
  }
  * { box-sizing: border-box; }
  .tag {
    display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 999px;
    background: var(--badge-bg); color: var(--badge-fg);
  }
  .empty { font-size: 12px; color: var(--muted); padding: 8px 0; }
  body {
    margin: 0; padding: 0;
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--fg); background: var(--bg);
    display: flex; flex-direction: column; height: 100vh;
  }
  .toolbar {
    display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
    padding: 10px 16px; border-bottom: 1px solid var(--border);
    background: var(--panel);
  }
  .btn {
    background: var(--panel); color: var(--fg); border: 1px solid var(--border);
    border-radius: 4px; padding: 4px 10px; cursor: pointer; font-size: 12px;
  }
  .btn:hover:not(:disabled) { border-color: var(--link); }
  .btn:disabled { opacity: 0.4; cursor: default; }
  .btn.primary { background: var(--accent); color: var(--accent-fg); border-color: transparent; }
  .btn.primary:hover { background: var(--accent-hover); }
  .spacer { flex: 1; }
  .pill {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
    border: 1px solid var(--border);
  }
  .pill.high { color: var(--high); border-color: var(--high); }
  .pill.med { color: var(--med); border-color: var(--med); }
  .pill.low { color: var(--low); border-color: var(--low); }
  .pill.stale { color: var(--med); border-color: var(--med); }
  .scroll { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 16px; }
  .header h1 { margin: 0 0 4px; font-size: 18px; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .sig { font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--muted); font-weight: normal; }
  .loc { color: var(--link); cursor: pointer; font-size: 12px; text-decoration: none; }
  .loc:hover { text-decoration: underline; }
  .summary { margin: 8px 0 0; font-size: 14px; line-height: 1.5; }
  .section {
    background: var(--panel); border: 1px solid var(--border);
    border-radius: 6px; padding: 12px 14px;
  }
  .section-head {
    display: flex; align-items: center; justify-content: space-between;
    margin-bottom: 10px; font-size: 11px; text-transform: uppercase;
    letter-spacing: 0.06em; color: var(--muted); font-weight: 600;
  }
  .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
  .graph-wrap { overflow-x: auto; padding: 4px 0; }
  .node { cursor: pointer; }
  .node rect { fill: var(--bg); stroke: var(--border); stroke-width: 1.2; rx: 6; }
  .node.center rect { stroke: var(--link); stroke-width: 2; }
  .node:hover rect { stroke: var(--link); }
  .node text { fill: var(--fg); font-family: var(--vscode-font-family); }
  .node .sub { fill: var(--muted); font-size: 10px; }
  .edge { fill: none; stroke: var(--border); stroke-width: 1.5; }
  .io-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
  .io-item { padding: 6px 8px; border-radius: 4px; background: var(--bg); border: 1px solid var(--border); font-size: 12px; }
  .io-item code { font-family: var(--vscode-editor-font-family); font-weight: 600; }
  .io-src { color: var(--muted); font-size: 11px; margin-left: 6px; }
  .bullets { margin: 0; padding-left: 18px; line-height: 1.5; font-size: 13px; }
  .rel-btn, .sym-link {
    background: none; border: none; padding: 0; color: var(--link);
    cursor: pointer; font-family: var(--vscode-editor-font-family); font-size: inherit;
  }
  .rel-btn:hover, .sym-link:hover { text-decoration: underline; }
  .stale-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 8px 12px; border-radius: 6px;
    border: 1px solid var(--med); background: rgba(210, 153, 34, 0.12);
    font-size: 12px;
  }
  .effects-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
  .effect-pill {
    font-size: 11px; padding: 2px 8px; border-radius: 999px;
    background: var(--badge-bg); color: var(--badge-fg);
  }
  .talk {
    border-top: 1px solid var(--border); background: var(--panel);
    padding: 10px 16px; display: flex; flex-direction: column; gap: 8px;
  }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip {
    background: var(--bg); color: var(--muted); border: 1px solid var(--border);
    border-radius: 999px; padding: 3px 10px; font-size: 11px; cursor: pointer;
  }
  .chip:hover { color: var(--fg); border-color: var(--link); }
  .talk-row { display: flex; gap: 8px; }
  .talk-row input {
    flex: 1; background: var(--input-bg); color: var(--input-fg);
    border: 1px solid var(--input-border); border-radius: 4px; padding: 6px 10px;
    font-size: 13px;
  }
</style>
</head>
<body>
  <div class="toolbar">
    <button class="btn" id="back" ${state.canBack ? "" : "disabled"} title="Back">←</button>
    <button class="btn" id="forward" ${state.canForward ? "" : "disabled"} title="Forward">→</button>
    <span class="pill ${critClass}">${crit.level} (${crit.score})</span>
    ${stale ? `<span class="pill stale">⚠ Stale</span>` : ""}
    <span class="spacer"></span>
    <button class="btn" id="paste">Paste AI result</button>
    <button class="btn primary" id="ask">${card ? (stale ? "Re-ask AI" : "Refresh AI") : "✨ Ask my AI"}</button>
  </div>

  <div class="scroll">
    <div class="header">
      <h1>
        <span>${esc(u.qualifiedName)}</span>
        <span class="sig">${esc(sig)}</span>
      </h1>
      <a class="loc" id="jump">${esc(u.path)}:${u.startLine + 1}</a>
      ${
        card
          ? `<p class="summary">${linkify(card.summary)}</p>`
          : `<p class="summary" style="color:var(--muted)">No AI explanation saved yet. Click <strong>✨ Ask my AI</strong> above to generate one, or explore the live call graph and inputs/outputs below.</p>`
      }
      ${
        card?.effects?.length
          ? `<div class="effects-row">${card.effects.map((e) => `<span class="effect-pill">${esc(e)}</span>`).join("")}</div>`
          : ""
      }
    </div>

    ${
      stale
        ? `<div class="stale-banner"><span>⚠ Code changed since this explanation was saved.</span><button class="btn primary" id="reask">Re-ask AI</button></div>`
        : ""
    }

    <div class="section">
      <div class="section-head">
        <span>${state.graphMode === "flow" ? "Execution Flow" : "Reference &amp; Connection Graph"}</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn" id="modeUnit" ${state.graphMode === "unit" ? 'style="border-color:var(--link)"' : ""}>Function Graph</button>
          <button class="btn" id="modeFile" ${state.graphMode === "file" ? 'style="border-color:var(--link)"' : ""}>File Graph</button>
          <button class="btn" id="modeFlow" ${state.graphMode === "flow" ? 'style="border-color:var(--link)"' : ""}>Flow</button>
          ${
            state.graphMode === "flow"
              ? `<button class="btn" id="flowDown" ${state.flowDirection === "downstream" ? 'style="border-color:var(--link)"' : ""}>Downstream</button>
                 <button class="btn" id="flowUp" ${state.flowDirection === "upstream" ? 'style="border-color:var(--link)"' : ""}>Upstream</button>`
              : `<button class="btn" id="depth1" ${state.depth === 1 ? 'style="border-color:var(--link)"' : ""}>1-hop</button>
                 <button class="btn" id="depth2" ${state.depth === 2 ? 'style="border-color:var(--link)"' : ""}>2-hop</button>`
          }
        </div>
      </div>
      <div class="graph-wrap">${graphHtml}</div>
    </div>

    <div class="grid2">
      <div class="section">
        <div class="section-head"><span>Fed From (Inputs)</span></div>
        ${inputsHtml}
      </div>
      <div class="section">
        <div class="section-head"><span>Output &amp; Side Effects</span></div>
        ${outputsHtml}
      </div>
    </div>

    ${
      card
        ? `<div class="grid2">
            <div class="section">
              <div class="section-head"><span>Purpose</span></div>
              <div style="font-size:13px;line-height:1.5">${linkify(card.purpose)}</div>
            </div>
            <div class="section">
              <div class="section-head"><span>Problem Solved</span></div>
              <div style="font-size:13px;line-height:1.5">${linkify(card.problemSolved)}</div>
            </div>
          </div>
          <div class="section">
            <div class="section-head"><span>Criticality</span><span>Confidence ${Math.round(card.confidence * 100)}%</span></div>
            <div style="font-size:13px;line-height:1.5">${linkify(card.criticalityReason)}</div>
          </div>
          ${
            card.relations.length
              ? `<div class="section">
                  <div class="section-head"><span>Relation Notes</span></div>
                  <ul class="bullets">
                    ${card.relations
                      .map(
                        (r) =>
                          `<li>${r.role === "calls" ? "calls" : "called by"} <button class="rel-btn" data-unit="${esc(r.unit)}">${esc(r.unit)}</button>: ${linkify(r.note)}</li>`,
                      )
                      .join("")}
                  </ul>
                </div>`
              : ""
          }
          ${
            card.gotchas.length
              ? `<div class="section">
                  <div class="section-head"><span>Gotchas</span></div>
                  <ul class="bullets">${card.gotchas.map((g) => `<li>${linkify(g)}</li>`).join("")}</ul>
                </div>`
              : ""
          }`
        : ""
    }
  </div>

  <div class="talk">
    <div class="chips">
      <button class="chip" data-q="Trace where each input is fed from in this codebase.">Trace where inputs come from</button>
      <button class="chip" data-q="What edge cases or failure modes could break this function?">What can break here?</button>
      <button class="chip" data-q="How could this function be simplified or made safer?">How to simplify?</button>
    </div>
    <form class="talk-row" id="talkForm">
      <input id="question" type="text" placeholder="Talk about ${esc(u.name)} with ${esc(state.aiLabel)}..." />
      <button class="btn primary" type="submit">Ask ${esc(state.aiLabel)}</button>
    </form>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
    bind("back", () => vscode.postMessage({ type: "back" }));
    bind("forward", () => vscode.postMessage({ type: "forward" }));
    bind("jump", () => vscode.postMessage({ type: "jump" }));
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
    document.querySelectorAll("[data-unit]").forEach((el) => {
      el.addEventListener("click", () => vscode.postMessage({ type: "selectUnit", unitId: el.getAttribute("data-unit") }));
    });
    document.querySelectorAll("[data-unit-id]").forEach((el) => {
      el.addEventListener("click", () => vscode.postMessage({ type: "selectUnit", unitId: el.getAttribute("data-unit-id") }));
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
    const srcLabel = callerNames.length ? `called by ${callerNames.join(", ")}` : "entry / direct call";
    for (const p of u.params) {
      items.push(`<li class="io-item"><code>${esc(p)}</code><span class="io-src">${esc(srcLabel)}</span></li>`);
    }
  }
  if (!items.length) {
    return `<div style="font-size:12px;color:var(--muted)">No parameters${sub.callers.length ? `; triggered by ${sub.callers.length} caller(s)` : ""}.</div>`;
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
    return `<div style="font-size:12px;color:var(--muted)">No explicit return annotation or recorded side effects.</div>`;
  }
  return parts.join("");
}

type ColRole = "caller2" | "caller1" | "center" | "callee1" | "callee2";

interface GraphNodeItem {
  id: string;
  label: string;
  sublabel: string;
  title: string;
  dotColor: string;
  attrName: "data-unit" | "data-file";
}

interface GraphCol {
  role: ColRole;
  label: string;
  items: GraphNodeItem[];
}

function renderLayeredSvg(
  cols: GraphCol[],
  centerId: string,
  edges: { from: string; to: string }[],
): string {
  const nodeW = 164;
  const nodeH = 44;
  const colGap = 52;
  const rowGap = 12;
  const padX = 12;
  const padY = 26;
  const maxRows = Math.max(1, ...cols.map((c) => c.items.length));
  const width = padX * 2 + cols.length * nodeW + (cols.length - 1) * colGap;
  const height = padY + maxRows * nodeH + (maxRows - 1) * rowGap + 12;

  const posByRole = new Map<string, { x: number; y: number; ci: number }>();
  const labels: string[] = [];
  const nodes: string[] = [];

  cols.forEach((col, ci) => {
    const x = padX + ci * (nodeW + colGap);
    labels.push(`<text x="${x + nodeW / 2}" y="14" text-anchor="middle" fill="var(--muted)" font-size="10">${esc(col.label)}</text>`);
    const colH = col.items.length * nodeH + Math.max(0, col.items.length - 1) * rowGap;
    const startY = padY + (height - padY - 12 - colH) / 2;
    col.items.forEach((item, ri) => {
      const y = startY + ri * (nodeH + rowGap);
      posByRole.set(`${col.role}:${item.id}`, { x, y, ci });
      const isCenter = col.role === "center";
      nodes.push(
        `<g class="node ${isCenter ? "center" : ""}" ${item.attrName}="${esc(item.id)}">
          <title>${esc(item.title)}</title>
          <rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" />
          <circle cx="${x + 12}" cy="${y + 16}" r="4" fill="${item.dotColor}" />
          <text x="${x + 22}" y="${y + 19}" font-size="12" font-weight="${isCenter ? "700" : "500"}">${esc(truncate(item.label, 18))}</text>
          <text class="sub" x="${x + 22}" y="${y + 34}">${esc(truncate(item.sublabel, 22))}</text>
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
      return `<path class="edge" d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" marker-end="url(#arrow)" />`;
    })
    .join("");

  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--border)" />
      </marker>
    </defs>
    ${labels.join("")}
    ${edgesSvg}
    ${nodes.join("")}
  </svg>`;
}

function buildFiveCols(
  depth: 1 | 2,
  labels: { in2: string; in1: string; center: string; out1: string; out2: string },
  items: { in2: GraphNodeItem[]; in1: GraphNodeItem[]; center: GraphNodeItem; out1: GraphNodeItem[]; out2: GraphNodeItem[] },
): GraphCol[] {
  const cols: GraphCol[] = [];
  if (depth === 2 && items.in2.length) cols.push({ role: "caller2", label: labels.in2, items: items.in2 });
  cols.push({ role: "caller1", label: labels.in1, items: items.in1 });
  cols.push({ role: "center", label: labels.center, items: [items.center] });
  cols.push({ role: "callee1", label: labels.out1, items: items.out1 });
  if (depth === 2 && items.out2.length) cols.push({ role: "callee2", label: labels.out2, items: items.out2 });
  return cols;
}

function renderGraphSvg(sub: Subgraph, graph: Graph, notes: Map<string, string>, depth: 1 | 2): string {
  const toItem = (unit: Unit): GraphNodeItem => {
    const crit = scoreCriticality(computeSignals(unit, graph));
    const dotColor = crit.level === "HIGH" ? "var(--high)" : crit.level === "MEDIUM" ? "var(--med)" : "var(--low)";
    const file = path.basename(unit.path);
    const note = notes.get(unit.id);
    return {
      id: unit.id,
      label: unit.name,
      sublabel: `${file}:${unit.startLine + 1}`,
      title: `${unit.id}${note ? ` — ${note}` : ""}`,
      dotColor,
      attrName: "data-unit",
    };
  };

  const cols = buildFiveCols(
    depth,
    { in2: "2-hop callers", in1: "Fed from (callers)", center: "Current", out1: "Feeds into (callees)", out2: "2-hop callees" },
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
    sublabel: `${unitCount} unit${unitCount === 1 ? "" : "s"}`,
    title: file,
    dotColor: isCenter ? "var(--link)" : "var(--low)",
    attrName: "data-file",
  });

  const cols = buildFiveCols(
    depth,
    { in2: "2-hop files in", in1: "Files feeding in", center: "Current file", out1: "Files fed into", out2: "2-hop files out" },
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

  const header = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px;flex-wrap:wrap">
    <span style="font-size:12px;color:var(--muted)">${flow.steps.length} step${flow.steps.length === 1 ? "" : "s"} (${flow.direction})${flow.truncated ? " · capped at 30" : ""}</span>
    ${
      missingCount > 0
        ? `<button class="btn primary" id="explainMissingFlow">Explain Missing Steps (${missingCount})</button>`
        : `<span style="font-size:11px;color:var(--low)">✓ All steps explained</span>`
    }
  </div>`;

  const rows = flow.steps
    .map((step, i) => {
      const hit = getCard(step.unit);
      const card = hit?.card;
      const stale = hit?.status === "stale";
      const effects = (card?.effects ?? []).slice(0, 3).map((e) => `<span class="tag">${esc(e)}</span>`).join("");
      const status = !hit
        ? `<span class="tag" style="color:var(--muted)">unexplained</span>`
        : stale
          ? `<span class="tag" style="color:var(--med)">stale</span>`
          : "";
      const cycleBadge = step.cycle ? `<span class="tag" style="color:var(--high)">cycle</span>` : "";
      const summary = card
        ? `<div style="font-size:12px;color:var(--muted);margin-top:2px">${esc(card.summary)}</div>`
        : "";
      return `<div style="margin-left:${step.depth * 18}px;padding:7px 10px;border-left:2px solid var(--border);margin-bottom:6px;background:rgba(128,128,128,0.04);border-radius:4px">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <span style="font-size:11px;color:var(--muted);min-width:18px">${i + 1}.</span>
          <button class="rel-btn" data-unit-id="${esc(step.unit.id)}">${esc(step.unit.qualifiedName)}</button>
          <span style="font-size:11px;color:var(--muted)">${esc(path.basename(step.unit.path))}:${step.unit.startLine + 1}</span>
          ${cycleBadge}${status}${effects}
        </div>
        ${summary}
      </div>`;
    })
    .join("");

  return `<div style="padding:4px 2px">${header}${rows || '<div class="empty">No flow steps found.</div>'}</div>`;
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}
