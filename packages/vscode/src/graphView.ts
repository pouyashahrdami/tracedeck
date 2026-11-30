import crypto from "node:crypto";
import path from "node:path";
import { computeSignals, scoreCriticality, type CardHit, type Graph, type Unit } from "../../engine/src/index.js";
import { KEEP_STATE_JS, esc } from "./inspectorCore.js";

export interface GraphState {
  graph: Graph;
  unit: Unit | undefined;
  getCard(unit: Unit): CardHit | undefined;
  /** Show every neighbour on that side instead of the top few. */
  expanded: { callers: boolean; callees: boolean };
}

/** Neighbours drawn per side before "+N more". Three columns of this many rows fit a short Panel. */
export const GRAPH_ROWS = 8;
const ROW_H = 32;
const TOP = 34;
const W = 960;
const NODE_W = 260;
const NODE_H = 24;

type Level = "HIGH" | "MEDIUM" | "LOW";

interface Neighbour {
  unit: Unit;
  level: Level;
  score: number;
}

/** Riskiest first, so the neighbours that matter survive the cut. Same function twice is one node. */
export function rankNeighbours(units: readonly Unit[], graph: Graph): Neighbour[] {
  const seen = new Set<string>();
  const out: Neighbour[] = [];
  for (const unit of units) {
    if (seen.has(unit.id)) continue;
    seen.add(unit.id);
    const { level, score } = scoreCriticality(computeSignals(unit, graph));
    out.push({ unit, level, score });
  }
  return out.sort((a, b) => b.score - a.score || a.unit.name.localeCompare(b.unit.name));
}

const statusOf = (hit: CardHit | undefined): "ok" | "stale" | "none" => (!hit ? "none" : hit.status === "stale" ? "stale" : "ok");
const RISK_MARK: Record<Level, string> = { HIGH: "H", MEDIUM: "M", LOW: "" };

function node(x: number, y: number, n: Neighbour, state: GraphState, edge: string): string {
  const st = statusOf(state.getCard(n.unit));
  const mark = RISK_MARK[n.level];
  const loc = `${path.basename(n.unit.path)}:${n.unit.startLine + 1}`;
  return `<g class="nd" data-act="select" data-id="${esc(n.unit.id)}" data-e="${edge}" transform="translate(${x},${y})" tabindex="0" role="button">
    <title>${esc(n.unit.qualifiedName)} · ${esc(n.unit.path)}:${n.unit.startLine + 1}</title>
    <rect width="${NODE_W}" height="${NODE_H}" rx="2"/><circle class="st-${st}" cx="12" cy="12" r="4.5"/>
    <text x="26" y="16">${esc(n.unit.name)}</text>
    <text class="f" x="${NODE_W - (mark ? 24 : 10)}" y="16" text-anchor="end">${esc(loc)}</text>
    ${mark ? `<text class="rk risk-${n.level}" x="${NODE_W - 10}" y="16" text-anchor="end">${mark}</text>` : ""}</g>`;
}

function moreNode(x: number, y: number, side: "callers" | "callees", count: number, open: boolean): string {
  const label = open ? "Show fewer" : `+ ${count} more`;
  return `<g class="nd more" data-act="toggle" data-side="${side}" transform="translate(${x},${y})" tabindex="0" role="button">
    <rect width="${NODE_W}" height="${NODE_H}" rx="2"/><text x="12" y="16">${label}</text></g>`;
}

export function renderGraphSvg(state: GraphState, u: Unit): string {
  const callers = rankNeighbours(state.graph.callersOf(u.id), state.graph);
  const callees = rankNeighbours(state.graph.calleesOf(u.id), state.graph);
  const shownL = state.expanded.callers ? callers : callers.slice(0, GRAPH_ROWS);
  const shownR = state.expanded.callees ? callees : callees.slice(0, GRAPH_ROWS);
  const moreL = callers.length > GRAPH_ROWS;
  const moreR = callees.length > GRAPH_ROWS;
  const rows = Math.max(shownL.length + (moreL ? 1 : 0), shownR.length + (moreR ? 1 : 0), 1);
  const H = TOP + rows * ROW_H + 8;
  const cx = (W - NODE_W) / 2;
  const cy = TOP + (rows * ROW_H) / 2 - NODE_H;
  const lx = 12;
  const rx = W - NODE_W - 12;
  let edges = "";
  let nodes = "";
  shownL.forEach((n, i) => {
    const y = TOP + i * ROW_H;
    edges += `<path class="ed" data-e="L${i}" d="M${lx + NODE_W},${y + 12} C${lx + NODE_W + 80},${y + 12} ${cx - 80},${cy + 12} ${cx},${cy + 12}"/>`;
    nodes += node(lx, y, n, state, `L${i}`);
  });
  shownR.forEach((n, i) => {
    const y = TOP + i * ROW_H;
    edges += `<path class="ed" data-e="R${i}" d="M${cx + NODE_W},${cy + 12} C${cx + NODE_W + 80},${cy + 12} ${rx - 80},${y + 12} ${rx},${y + 12}"/>`;
    nodes += node(rx, y, n, state, `R${i}`);
  });
  if (moreL) nodes += moreNode(lx, TOP + shownL.length * ROW_H, "callers", callers.length - GRAPH_ROWS, state.expanded.callers);
  if (moreR) nodes += moreNode(rx, TOP + shownR.length * ROW_H, "callees", callees.length - GRAPH_ROWS, state.expanded.callees);
  const centre = scoreCriticality(computeSignals(u, state.graph)).level;
  return `<svg class="graph" viewBox="0 0 ${W} ${H}" role="img" aria-label="Call graph around ${esc(u.name)}">
    <text class="col" x="${lx}" y="18">Called by · ${callers.length}</text>
    <text class="col" x="${cx}" y="18">Current</text>
    <text class="col" x="${rx}" y="18">Calls · ${callees.length}</text>
    ${edges}${nodes}
    <g class="nd ctr" data-act="jump" transform="translate(${cx},${cy})" tabindex="0" role="button">
      <title>Go to ${esc(u.path)}:${u.startLine + 1}</title>
      <rect width="${NODE_W}" height="${NODE_H}" rx="2"/><circle class="st-${statusOf(state.getCard(u))}" cx="12" cy="12" r="4.5"/>
      <text x="26" y="16">${esc(u.name)}</text>
      ${RISK_MARK[centre] ? `<text class="rk risk-${centre}" x="${NODE_W - 10}" y="16" text-anchor="end">${RISK_MARK[centre]}</text>` : ""}</g>
  </svg>`;
}

export function renderGraphPanel(state: GraphState): string {
  const nonce = crypto.randomBytes(16).toString("hex");
  const body = state.unit
    ? renderGraphSvg(state, state.unit)
    : `<div class="empty">Put the cursor inside a function to see its call graph.</div>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">${CSS}</style></head><body data-keep data-key="${esc(state.unit?.id ?? "")}">${body}
<script nonce="${nonce}">
const vs = acquireVsCodeApi();
${KEEP_STATE_JS}
const act = (el) => vs.postMessage({ type: el.dataset.act, id: el.dataset.id, side: el.dataset.side });
document.addEventListener("click", (e) => { const el = e.target.closest("[data-act]"); if (el) act(el); });
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.closest) { const el = e.target.closest("[data-act]"); if (el) { e.preventDefault(); act(el); } }
});
document.addEventListener("mouseover", (e) => {
  document.querySelectorAll(".ed.on").forEach((p) => p.classList.remove("on"));
  const n = e.target.closest(".nd"); const id = n && n.dataset.e;
  if (id) document.querySelector('.ed[data-e="' + id + '"]')?.classList.add("on");
});
</script></body></html>`;
}

/** Styles for the graph SVG itself; the editor Inspector reuses them. */
export const GRAPH_SVG_CSS = `
svg.graph{display:block;width:100%;max-width:1200px;margin:0 auto;height:auto}
.nd{cursor:pointer}
.nd rect{fill:var(--vscode-editorWidget-background,var(--vscode-sideBar-background));stroke:var(--vscode-panel-border,#8884)}
.nd:hover rect,.nd:focus rect{stroke:var(--vscode-focusBorder)}
.nd:focus{outline:none}
.nd text{font:12px var(--vscode-font-family);fill:var(--vscode-foreground);pointer-events:none}
.nd .f{fill:var(--vscode-descriptionForeground);font-size:11px}
.nd.ctr rect{fill:var(--vscode-list-activeSelectionBackground);stroke:var(--vscode-focusBorder)}
.nd.ctr text{font-weight:600;font-family:var(--vscode-editor-font-family);fill:var(--vscode-list-activeSelectionForeground,var(--vscode-foreground))}
.nd.more rect{fill:none;stroke-dasharray:3 3}
.nd.more text{fill:var(--vscode-textLink-foreground)}
.nd circle{fill:none;stroke-width:1.3}
.st-ok{stroke:var(--vscode-testing-iconPassed,#73c991)}.st-stale{stroke:var(--vscode-editorWarning-foreground)}.st-none{stroke:var(--vscode-descriptionForeground)}
.rk{font-size:11px;font-weight:700}.risk-HIGH{fill:var(--vscode-errorForeground)!important}.risk-MEDIUM{fill:var(--vscode-editorWarning-foreground)!important}
.col{font:11px var(--vscode-font-family);text-transform:uppercase;letter-spacing:.05em;fill:var(--vscode-descriptionForeground)}
.ed{fill:none;stroke:var(--vscode-panel-border,#8884);stroke-width:1.2}
.ed.on{stroke:var(--vscode-focusBorder);stroke-width:1.6}
`;

const CSS = `
html,body{margin:0;height:100%}
body{color:var(--vscode-foreground);font:var(--vscode-font-size)/1.5 var(--vscode-font-family);background:transparent;overflow:auto;padding:4px 8px}
.empty{padding:12px;color:var(--vscode-descriptionForeground)}
${GRAPH_SVG_CSS}`;
