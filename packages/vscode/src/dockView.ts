import crypto from "node:crypto";
import path from "node:path";
import {
  blastRadius,
  computeSignals,
  estimateComplexity,
  scoreCriticality,
  traceFlow,
  verifyCard,
  type Card,
  type CardHit,
  type Graph,
  type Level,
  type Unit,
} from "../../engine/src/index.js";
import { primaryAction, riskSentence } from "./dockCore.js";
import { KEEP_STATE_JS, esc } from "./inspectorCore.js";

export type DockTab = "brief" | "flow";

export interface DockState {
  graph: Graph;
  unit: Unit | undefined;
  hit: CardHit | undefined;
  tab: DockTab;
  flowDirection: "downstream" | "upstream";
  canBack: boolean;
  canForward: boolean;
  pinned?: boolean;
  aiLabel: string;
  getCard(unit: Unit): CardHit | undefined;
}

const ICON = {
  ok: `<path d="M5.6 8.2l1.8 1.8 3.2-3.6"/><circle cx="8" cy="8" r="5.5"/>`,
  stale: `<path d="M8 2.6l5.8 10H2.2z"/><path d="M8 6.8v3M8 11.5v.1"/>`,
  none: `<circle cx="8" cy="8" r="5.5"/>`,
  spark: `<path d="M8 2l1.4 3.6L13 7l-3.6 1.4L8 12l-1.4-3.6L3 7l3.6-1.4z"/>`,
  back: `<path d="M13 8H3M7 4L3 8l4 4"/>`,
  fwd: `<path d="M3 8h10M9 4l4 4-4 4"/>`,
  copy: `<rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1"/><path d="M3 10.5V3.5a1 1 0 011-1h7"/>`,
  blast: `<circle cx="8" cy="8" r="1.6"/><circle cx="8" cy="8" r="5.4"/>`,
  jump: `<path d="M6 3h7v7M13 3L5 11"/>`,
  editor: `<rect x="2.5" y="3" width="11" height="10" rx="1"/><path d="M9 3v10"/>`,
  file: `<path d="M4 2h5l3.5 3.5V14H4z"/><path d="M9 2v3.5h3.5"/>`,
  graph: `<circle cx="3.5" cy="8" r="1.8"/><circle cx="12.5" cy="3.8" r="1.8"/><circle cx="12.5" cy="12.2" r="1.8"/><path d="M5.1 7.2l5.8-2.6M5.1 8.8l5.8 2.6"/>`,
  send: `<path d="M2.5 8l11-5-4 11-2-4.5z"/>`,
  pin: `<path d="M5.5 3h5l-.8 4 1.8 2v1H8.5v3.5l-.5.5-.5-.5V10H4.5V9l1.8-2z"/>`,
} as const;
export const icon = (n: keyof typeof ICON) => `<svg class="i" viewBox="0 0 16 16" aria-hidden="true">${ICON[n]}</svg>`;

const statusOf = (hit: CardHit | undefined): "ok" | "stale" | "none" => (!hit ? "none" : hit.status === "stale" ? "stale" : "ok");
const glyph = (hit: CardHit | undefined) => `<span class="st-${statusOf(hit)}">${icon(statusOf(hit))}</span>`;

function unitRow(u: Unit, state: DockState, extra = ""): string {
  return `<button class="row" data-act="select" data-id="${esc(u.id)}" title="${esc(u.path)}:${u.startLine + 1}">
    ${glyph(state.getCard(u))}<span class="lbl">${esc(u.name)}</span><span class="desc">${esc(path.basename(u.path))}</span>${extra}</button>`;
}

/** The one-sentence risk summary shown in the dock and the editor Inspector. */
/** Callout for card claims the call graph does not back up; empty when the card checks out. */
export function renderUnverified(card: Card | undefined, u: Unit, graph: Graph): string {
  const problems = card ? verifyCard(card, u, graph) : [];
  if (problems.length === 0) return "";
  const claims = problems.map((p) => `${p.problem === "not-a-callee" ? "calls" : "called by"} ${esc(p.relation.unit.split("#").pop() ?? p.relation.unit)}`);
  return `<div class="callout">${icon("stale")}<span><b>Not backed by the call graph:</b> ${claims.join(", ")}</span></div>`;
}

export function describeRisk(graph: Graph, u: Unit, precomputed?: ReturnType<typeof blastRadius>): { level: Level; lead: string; rest: string } {
  const sig = computeSignals(u, graph);
  const level = scoreCriticality(sig).level;
  const blast = precomputed !== undefined ? precomputed : blastRadius(u.id, graph);
  const text = riskSentence({
    level,
    entryPoints: blast?.entryPoints.length ?? 0,
    callers: blast?.affected.length ?? 0,
    sure: blast?.sure,
    tags: sig.sensitive,
  });
  return { level, ...text };
}

const REACH_CAP = 5;

/** What a change can reach: entry points and sensitive code upstream, as clickable names. Empty when nothing calls the unit. */
export function renderReach(graph: Graph, u: Unit, precomputed?: ReturnType<typeof blastRadius>): string {
  const r = precomputed !== undefined ? precomputed : blastRadius(u.id, graph);
  if (!r || r.affected.length === 0) return "";
  const link = (x: Unit) => `<button class="link" data-act="select" data-id="${esc(x.id)}" data-unit-id="${esc(x.id)}" title="${esc(x.path)}:${x.startLine + 1}">${esc(x.name)}</button>`;
  const list = (us: Unit[]) => us.slice(0, REACH_CAP).map(link).join(", ") + (us.length > REACH_CAP ? ` +${us.length - REACH_CAP} more` : "");
  const entries = r.entryPoints.length ? `<div class="small"><b>Entry points:</b> ${list(r.entryPoints.map((n) => n.unit))}</div>` : "";
  const sens = Object.entries(r.sensitive)
    .map(([tag, us]) => [tag, us.filter((x) => x.id !== u.id)] as const)
    .filter(([, us]) => us.length > 0)
    .map(([tag, us]) => `<div class="small"><b>${esc(tag)}:</b> ${list(us)}</div>`)
    .join("");
  if (!entries && !sens) return "";
  return `<details class="more" open><summary>Reaches</summary>${entries}${sens}</details>`;
}

function renderComplexity(u: Unit): string {
  const c = estimateComplexity(u);
  if (c.estimatedTime === "O(1)" && c.estimatedSpace === "O(1)" && c.perfFlags.length === 0) return "";
  const flags = c.perfFlags.length ? ` · ${c.perfFlags.map(esc).join(", ")}` : "";
  return `<div class="dim small"><b>Complexity:</b> ${esc(c.estimatedTime)} time, ${esc(c.estimatedSpace)} space${flags}</div>`;
}

function renderNeighbors(graph: Graph, u: Unit): string {
  const callers = graph.callersOf(u.id);
  const callees = graph.calleesOf(u.id);
  if (callers.length === 0 && callees.length === 0) return "";
  const link = (x: Unit) => `<button class="link" data-act="select" data-id="${esc(x.id)}" data-unit-id="${esc(x.id)}" title="${esc(x.path)}:${x.startLine + 1}">${esc(x.name)}</button>`;
  const list = (us: Unit[]) => us.slice(0, 6).map(link).join(", ") + (us.length > 6 ? ` +${us.length - 6} more` : "");
  const cIn = callers.length ? `<div class="small"><b>Callers (${callers.length}):</b> ${list(callers)}</div>` : "";
  const cOut = callees.length ? `<div class="small"><b>Callees (${callees.length}):</b> ${list(callees)}</div>` : "";
  return `<div class="neighbors">${cIn}${cOut}</div>`;
}

function renderBrief(s: DockState, u: Unit): string {
  const { graph, hit } = s;
  const blast = blastRadius(u.id, graph);
  const crit = describeRisk(graph, u, blast);
  const risk = crit;
  const card = hit?.card;
  const action = primaryAction(hit?.status);
  const more =
    card && (card.purpose || card.problemSolved || card.criticalityReason)
      ? `<details class="more"><summary>More</summary>
          ${card.purpose ? `<h4>Purpose</h4><p>${esc(card.purpose)}</p>` : ""}
          ${card.problemSolved ? `<h4>Problem solved</h4><p>${esc(card.problemSolved)}</p>` : ""}
          ${card.criticalityReason ? `<h4>Why this risk level</h4><p>${esc(card.criticalityReason)}</p>` : ""}
        </details>`
      : "";
  return `<div class="pane">
    <div class="name"><span class="mono title">${esc(u.qualifiedName)}</span><button class="link small" data-act="jump">${esc(path.basename(u.path))}:${u.startLine + 1}</button></div>
    <div class="risk risk-${crit.level}">${icon("blast")}<span><b>${esc(risk.lead)}</b> ${esc(risk.rest)}</span></div>
    ${renderComplexity(u)}
    ${card ? `<p>${esc(card.summary)}</p>` : `<p class="dim">Not explained yet. Ask your AI to write a card, or explore the graph.</p>`}
    ${card?.effects?.length ? `<div class="dim small">Effects: ${card.effects.map(esc).join(", ")}</div>` : ""}
    ${(card?.gotchas ?? []).slice(0, 2).map((g) => `<div class="callout">${icon("stale")}<span>${esc(g)}</span></div>`).join("")}
    ${renderUnverified(card, u, graph)}
    ${renderNeighbors(graph, u)}
    ${renderReach(graph, u, blast)}
    ${hit?.status === "stale" ? `<div class="dim small">Code changed since this was explained.</div>` : ""}
    <div class="acts">
      ${action ? `<button class="btn" data-act="ask">${icon("spark")} ${action.label}</button>` : ""}
      <button class="ibtn" data-act="showGraph" title="Show call graph in the Panel">${icon("graph")}</button>
      <button class="ibtn" data-act="blast" title="Show what a change reaches">${icon("blast")}</button>
      <button class="ibtn" data-act="copyMd" title="Copy as Markdown">${icon("copy")}</button>
      <button class="ibtn" data-act="openEditor" title="Open in editor">${icon("editor")}</button>
    </div>
    ${more}
  </div>`;
}

export function renderFlow(s: Pick<DockState, "graph" | "flowDirection" | "getCard">, u: Unit): string {
  const flow = traceFlow(s.graph, u.id, { direction: s.flowDirection });
  const unique = [...new Map(flow.steps.map((st) => [st.unit.id, st.unit])).values()];
  const missing = unique.filter((x) => { const h = s.getCard(x); return !h || h.status === "stale"; }).length;
  const steps = flow.steps
    .map((st, i) => {
      const tags = computeSignals(st.unit, s.graph).sensitive.join(", ");
      return `<button class="step ${st.unit.id === u.id ? "sel" : ""}" style="--d:${st.depth}" data-act="select" data-id="${esc(st.unit.id)}">
        <span class="n">${i + 1}</span>${glyph(s.getCard(st.unit))}<span class="lbl">${esc(st.unit.name)}</span>${st.cycle ? `<span class="desc">cycle</span>` : ""}<span class="fx">${esc(tags)}</span></button>`;
    })
    .join("");
  const dir = (d: "downstream" | "upstream", label: string) =>
    `<button data-act="dir" data-dir="${d}" aria-pressed="${s.flowDirection === d}">${label}</button>`;
  return `<div class="seg">${dir("downstream", "Downstream")}${dir("upstream", "Upstream")}</div>
    <div class="steps">${steps}</div>
    ${flow.truncated ? `<div class="dim small pad">Trace cut off at ${flow.steps.length} steps.</div>` : ""}
    ${missing ? `<div class="dim small pad">${missing} ${missing === 1 ? "step has" : "steps have"} no current explanation. <button class="link" data-act="explainMissing">Ask AI for them</button></div>` : ""}`;
}

export function renderDock(s: DockState): string {
  const nonce = crypto.randomBytes(16).toString("hex");
  const u = s.unit;
  const tabs = (["brief", "flow"] as const)
    .map((t) => `<button role="tab" data-act="tab" data-tab="${t}" aria-selected="${s.tab === t}">${t[0]!.toUpperCase() + t.slice(1)}</button>`)
    .join("");
  const body = !u
    ? `<div class="empty">Put the cursor inside a function to see it here.</div>`
    : s.tab === "flow" ? renderFlow(s, u) : renderBrief(s, u);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">${DOCK_CSS}</style></head><body data-key="${esc(u?.id ?? "")}|${s.tab}${s.flowDirection}">
<div class="top"><div class="tabs" role="tablist">${tabs}</div>
  <span class="nav"><button class="ibtn" data-act="pin" aria-pressed="${Boolean(s.pinned)}" title="${s.pinned ? "Unpin from this function" : "Pin to this function (ignore cursor moves)"}">${icon("pin")}</button><button class="ibtn" data-act="back" title="Back" ${s.canBack ? "" : "disabled"}>${icon("back")}</button><button class="ibtn" data-act="forward" title="Forward" ${s.canForward ? "" : "disabled"}>${icon("fwd")}</button></span></div>
<div class="scroll" data-keep>${body}</div>
${u ? `<form class="ask" id="ask"><div class="box"><input id="q" type="text" placeholder="Ask ${esc(s.aiLabel)} about ${esc(u.name)}" aria-label="Ask about ${esc(u.name)}"><button class="ibtn" type="submit" title="Send">${icon("send")}</button></div>
<span class="dim small">Answers come back as a saved card. <button type="button" class="link" data-act="paste">Paste answer</button></span></form>` : ""}
<script nonce="${nonce}">
const vs = acquireVsCodeApi();
${KEEP_STATE_JS}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]"); if (!el || el.disabled) return;
  vs.postMessage({ type: el.dataset.act, id: el.dataset.id, tab: el.dataset.tab, dir: el.dataset.dir });
});
document.getElementById("ask")?.addEventListener("submit", (e) => {
  e.preventDefault(); const i = document.getElementById("q");
  if (i.value.trim()) { vs.postMessage({ type: "followUp", question: i.value.trim() }); i.value = ""; i.dispatchEvent(new Event("input")); }
});
document.addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLInputElement;
  if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); vs.postMessage({ type: "back" }); }
  else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); vs.postMessage({ type: "forward" }); }
  else if (e.key === "/" && !typing) { e.preventDefault(); document.getElementById("q")?.focus(); }
});
</script></body></html>`;
}

export const DOCK_CSS = `
:root{--edge:var(--vscode-panel-border,var(--vscode-widget-border,#8884));--dim:var(--vscode-descriptionForeground);--acc:var(--vscode-textLink-foreground)}
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{display:flex;flex-direction:column;color:var(--vscode-foreground);font:var(--vscode-font-size)/1.5 var(--vscode-font-family);background:transparent}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;text-align:left}
button:disabled{opacity:.4;cursor:default}
:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
.i{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.2;stroke-linecap:round;stroke-linejoin:round}
.top{display:flex;justify-content:space-between;align-items:center;padding-right:8px;border-bottom:1px solid var(--edge);flex:none}
.top{flex-wrap:wrap}
.tabs{display:flex;gap:14px;padding:0 12px}
.tabs button{padding:6px 0;font-size:calc(var(--vscode-font-size)*.85);text-transform:uppercase;letter-spacing:.04em;color:var(--dim);border-bottom:1px solid transparent;margin-bottom:-1px}
.tabs button[aria-selected="true"]{color:var(--vscode-foreground);border-color:var(--vscode-foreground)}
.nav{display:flex}
.ibtn{width:24px;height:24px;display:grid;place-items:center;border-radius:4px;color:var(--dim)}
.ibtn[aria-pressed="true"]{color:var(--acc);background:var(--vscode-toolbar-hoverBackground)}
.ibtn:hover:not(:disabled){background:var(--vscode-toolbar-hoverBackground);color:var(--vscode-foreground)}
.scroll{flex:1;overflow:auto;min-height:0;min-width:0}
.pane{padding:10px 12px 14px;display:grid;grid-template-columns:minmax(0,1fr);gap:9px;overflow-wrap:anywhere}
.pane p{margin:0}
.name{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:8px}
.title{font-weight:600;font-size:calc(var(--vscode-font-size)*1.08);overflow-wrap:anywhere}
.mono{font-family:var(--vscode-editor-font-family)}
.dim{color:var(--dim)}.small{font-size:calc(var(--vscode-font-size)*.92)}
.link{color:var(--acc)}.link:hover{text-decoration:underline}
.risk{display:flex;gap:7px;align-items:flex-start}.risk .i{margin-top:3px}
.risk-HIGH .i,.risk-HIGH b{color:var(--vscode-errorForeground)}
.risk-MEDIUM .i,.risk-MEDIUM b{color:var(--vscode-editorWarning-foreground)}
.callout{display:flex;gap:7px;align-items:flex-start;border-left:2px solid var(--vscode-editorWarning-foreground);padding-left:8px}
.callout .i{color:var(--vscode-editorWarning-foreground);margin-top:3px}
.acts{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.btn{background:var(--vscode-button-background);color:var(--vscode-button-foreground);height:26px;padding:0 12px;border-radius:2px;display:inline-flex;align-items:center;gap:6px;margin-right:4px}
.btn:hover{background:var(--vscode-button-hoverBackground)}
.more summary{cursor:pointer;color:var(--dim)}.more h4{margin:8px 0 2px;font-size:inherit;color:var(--dim);font-weight:600}.more p{margin:0}
.st-ok{color:var(--vscode-testing-iconPassed,#73c991)}.st-stale{color:var(--vscode-editorWarning-foreground)}.st-none{color:var(--dim)}
.cap{padding:6px 12px 2px;color:var(--dim);font-size:calc(var(--vscode-font-size)*.92)}
.pad{padding:2px 12px}
.row,.step{display:flex;gap:6px;align-items:center;width:100%;height:22px;padding:0 12px 0 14px;white-space:nowrap;position:relative}
.row:hover,.step:hover{background:var(--vscode-list-hoverBackground)}
.step.sel{background:var(--vscode-list-inactiveSelectionBackground)}
.row .lbl,.step .lbl{overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;min-width:0;max-width:62%}
.row .desc,.step .desc{color:var(--dim);overflow:hidden;white-space:nowrap;min-width:0;text-overflow:ellipsis;font-size:calc(var(--vscode-font-size)*.92)}
.seg{display:flex;gap:14px;padding:6px 12px}
.seg button{color:var(--dim);border-bottom:1px solid transparent}.seg button[aria-pressed="true"]{color:var(--vscode-foreground);border-color:var(--vscode-foreground)}
.step{padding-left:calc(12px + var(--d,0)*14px)}
.step .n{width:16px;text-align:right;color:var(--dim);font-size:calc(var(--vscode-font-size)*.85);flex:none}
.step .fx{margin-left:auto;color:var(--dim);font-size:calc(var(--vscode-font-size)*.85);font-family:var(--vscode-editor-font-family);overflow:hidden;text-overflow:ellipsis}
.empty{padding:16px 12px;color:var(--dim)}
.ask{border-top:1px solid var(--edge);padding:8px 12px;display:grid;gap:6px;flex:none}
.box{display:flex;align-items:center;background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);border-radius:2px;padding-left:6px}
.box:focus-within{border-color:var(--vscode-focusBorder)}
.box input{flex:1;min-width:0;background:none;border:0;outline:0;color:var(--vscode-input-foreground);font:inherit;height:26px}
.box input::placeholder{color:var(--vscode-input-placeholderForeground)}
`;
