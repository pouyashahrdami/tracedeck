import * as vscode from "vscode";
import crypto from "node:crypto";
import path from "node:path";
import {
  buildSubgraph,
  computeSignals,
  scoreCriticality,
  type CardHit,
  type Graph,
  type Subgraph,
  type Unit,
} from "../../engine/src/index.js";

export interface InspectorCallbacks {
  getGraph(): Graph;
  getCard(unit: Unit): CardHit | undefined;
  onAsk(unitId: string): void;
  onPaste(unitId: string): void;
  onFollowUp(unitId: string, question: string): void;
  onJump(unit: Unit): void;
}

export type WebviewMessage =
  | { type: "selectUnit"; unitId: string }
  | { type: "jump" }
  | { type: "back" }
  | { type: "forward" }
  | { type: "setDepth"; depth: 1 | 2 }
  | { type: "ask" }
  | { type: "paste" }
  | { type: "followUp"; question: string };

export class InspectorController implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private history: string[] = [];
  private cursor = -1;
  private depth: 1 | 2 = 1;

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
    const hit = this.cb.getCard(sub.center);
    this.panel.title = `CodeAtlas: ${sub.center.name}`;
    this.panel.webview.html = renderHtml(sub, graph, hit, {
      canBack: this.cursor > 0,
      canForward: this.cursor < this.history.length - 1,
      depth: this.depth,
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
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderHtml(sub: Subgraph, graph: Graph, hit: CardHit | undefined, state: ViewState): string {
  const u = sub.center;
  const crit = scoreCriticality(computeSignals(u, graph));
  const critClass = crit.level === "HIGH" ? "high" : crit.level === "MEDIUM" ? "med" : "low";
  const nonce = crypto.randomBytes(16).toString("hex");
  const sig = `(${(u.params ?? []).join(", ")})${u.returnType ? `: ${u.returnType}` : ""}`;
  const card = hit?.card;
  const stale = hit?.status === "stale";

  const relationNotes = new Map<string, string>();
  for (const r of card?.relations ?? []) {
    relationNotes.set(r.unit, r.note);
  }

  const graphHtml = renderGraphSvg(sub, graph, relationNotes, state.depth);

  const inputsHtml = renderInputs(u, card, sub);
  const outputsHtml = renderOutputs(u, card);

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
  .rel-btn {
    background: none; border: none; padding: 0; color: var(--link);
    cursor: pointer; font-family: var(--vscode-editor-font-family); font-size: 12px;
  }
  .rel-btn:hover { text-decoration: underline; }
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
          ? `<p class="summary">${esc(card.summary)}</p>`
          : `<p class="summary" style="color:var(--muted)">No AI explanation saved yet. Click <strong>✨ Ask my AI</strong> above to generate one, or explore the live call graph and inputs/outputs below.</p>`
      }
    </div>

    <div class="section">
      <div class="section-head">
        <span>Reference &amp; Connection Graph</span>
        <div>
          <button class="btn" id="depth1" ${state.depth === 1 ? 'style="border-color:var(--link)"' : ""}>1-hop</button>
          <button class="btn" id="depth2" ${state.depth === 2 ? 'style="border-color:var(--link)"' : ""}>2-hop</button>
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
              <div style="font-size:13px;line-height:1.5">${esc(card.purpose)}</div>
            </div>
            <div class="section">
              <div class="section-head"><span>Problem Solved</span></div>
              <div style="font-size:13px;line-height:1.5">${esc(card.problemSolved)}</div>
            </div>
          </div>
          <div class="section">
            <div class="section-head"><span>Criticality</span><span>Confidence ${Math.round(card.confidence * 100)}%</span></div>
            <div style="font-size:13px;line-height:1.5">${esc(card.criticalityReason)}</div>
          </div>
          ${
            card.relations.length
              ? `<div class="section">
                  <div class="section-head"><span>Relation Notes</span></div>
                  <ul class="bullets">
                    ${card.relations
                      .map(
                        (r) =>
                          `<li>${r.role === "calls" ? "calls" : "called by"} <button class="rel-btn" data-unit="${esc(r.unit)}">${esc(r.unit)}</button>: ${esc(r.note)}</li>`,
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
                  <ul class="bullets">${card.gotchas.map((g) => `<li>${esc(g)}</li>`).join("")}</ul>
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
      <input id="question" type="text" placeholder="Talk about ${esc(u.name)} in AI chat..." />
      <button class="btn primary" type="submit">Ask in Chat</button>
    </form>
  </div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
    bind("back", () => vscode.postMessage({ type: "back" }));
    bind("forward", () => vscode.postMessage({ type: "forward" }));
    bind("jump", () => vscode.postMessage({ type: "jump" }));
    bind("ask", () => vscode.postMessage({ type: "ask" }));
    bind("paste", () => vscode.postMessage({ type: "paste" }));
    bind("depth1", () => vscode.postMessage({ type: "setDepth", depth: 1 }));
    bind("depth2", () => vscode.postMessage({ type: "setDepth", depth: 2 }));
    document.querySelectorAll("[data-unit]").forEach((el) => {
      el.addEventListener("click", () => vscode.postMessage({ type: "selectUnit", unitId: el.getAttribute("data-unit") }));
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

function renderInputs(u: Unit, card: CardHit["card"] | undefined, sub: Subgraph): string {
  const items: string[] = [];
  if (card?.inputs?.length) {
    for (const inp of card.inputs) {
      items.push(
        `<li class="io-item"><code>${esc(inp.name)}</code><span class="io-src">from ${esc(inp.source)}</span><div style="margin-top:3px">${esc(inp.note)}</div></li>`,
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

function renderOutputs(u: Unit, card: CardHit["card"] | undefined): string {
  const parts: string[] = [];
  if (card?.outputs) {
    parts.push(
      `<div class="io-item"><code>${esc(card.outputs.type || "return")}</code><div style="margin-top:3px">${esc(card.outputs.description)}</div></div>`,
    );
  } else if (u.returnType) {
    parts.push(`<div class="io-item"><code>${esc(u.returnType)}</code><span class="io-src">AST return type</span></div>`);
  }
  if (card?.sideEffects.length) {
    parts.push(
      `<ul class="bullets" style="margin-top:8px">${card.sideEffects.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>`,
    );
  }
  if (!parts.length) {
    return `<div style="font-size:12px;color:var(--muted)">No explicit return annotation or recorded side effects.</div>`;
  }
  return parts.join("");
}

function renderGraphSvg(sub: Subgraph, graph: Graph, notes: Map<string, string>, depth: 1 | 2): string {
  type ColRole = "caller2" | "caller1" | "center" | "callee1" | "callee2";
  const cols: { role: ColRole; label: string; units: Unit[] }[] = [];
  const callers2 = sub.callers.filter((c) => c.hop === 2).map((c) => c.unit);
  const callers1 = sub.callers.filter((c) => c.hop === 1).map((c) => c.unit);
  const callees1 = sub.callees.filter((c) => c.hop === 1).map((c) => c.unit);
  const callees2 = sub.callees.filter((c) => c.hop === 2).map((c) => c.unit);

  if (depth === 2 && callers2.length) cols.push({ role: "caller2", label: "2-hop callers", units: callers2 });
  cols.push({ role: "caller1", label: "Fed from (callers)", units: callers1 });
  cols.push({ role: "center", label: "Current", units: [sub.center] });
  cols.push({ role: "callee1", label: "Feeds into (callees)", units: callees1 });
  if (depth === 2 && callees2.length) cols.push({ role: "callee2", label: "2-hop callees", units: callees2 });

  const nodeW = 164;
  const nodeH = 44;
  const colGap = 52;
  const rowGap = 12;
  const padX = 12;
  const padY = 26;
  const maxRows = Math.max(1, ...cols.map((c) => c.units.length));
  const width = padX * 2 + cols.length * nodeW + (cols.length - 1) * colGap;
  const height = padY + maxRows * nodeH + (maxRows - 1) * rowGap + 12;

  const posByRole = new Map<string, { x: number; y: number; ci: number }>();
  const labels: string[] = [];
  const nodes: string[] = [];

  cols.forEach((col, ci) => {
    const x = padX + ci * (nodeW + colGap);
    labels.push(`<text x="${x + nodeW / 2}" y="14" text-anchor="middle" fill="var(--muted)" font-size="10">${esc(col.label)}</text>`);
    const colH = col.units.length * nodeH + Math.max(0, col.units.length - 1) * rowGap;
    const startY = padY + (height - padY - 12 - colH) / 2;
    col.units.forEach((unit, ri) => {
      const y = startY + ri * (nodeH + rowGap);
      posByRole.set(`${col.role}:${unit.id}`, { x, y, ci });
      const isCenter = col.role === "center";
      const crit = scoreCriticality(computeSignals(unit, graph));
      const dot = crit.level === "HIGH" ? "var(--high)" : crit.level === "MEDIUM" ? "var(--med)" : "var(--low)";
      const file = path.basename(unit.path);
      const note = notes.get(unit.id);
      nodes.push(
        `<g class="node ${isCenter ? "center" : ""}" data-unit="${esc(unit.id)}">
          <title>${esc(unit.id)}${note ? ` — ${esc(note)}` : ""}</title>
          <rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" />
          <circle cx="${x + 12}" cy="${y + 16}" r="4" fill="${dot}" />
          <text x="${x + 22}" y="${y + 19}" font-size="12" font-weight="${isCenter ? "700" : "500"}">${esc(truncate(unit.name, 18))}</text>
          <text class="sub" x="${x + 22}" y="${y + 34}">${esc(truncate(file, 22))}:${unit.startLine + 1}</text>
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
  const edgesSvg = sub.edges
    .map((e) => {
      const isDownstream = e.from === sub.center.id || posByRole.has(`callee1:${e.from}`);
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

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}
