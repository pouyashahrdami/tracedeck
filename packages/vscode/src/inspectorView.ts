import crypto from "node:crypto";
import type { CardHit, Graph, Unit } from "../../engine/src/index.js";
import { primaryAction } from "./dockCore.js";
import { DOCK_CSS, describeRisk, icon, renderFlow, renderReach, renderUnverified } from "./dockView.js";
import { KEEP_STATE_JS, esc, linkifySymbols } from "./inspectorCore.js";

export interface ViewState {
  canBack: boolean;
  canForward: boolean;
  flowDirection: "downstream" | "upstream";
  aiLabel: string;
  getCard(unit: Unit): CardHit | undefined;
}

function section(title: string, body: string, open = true): string {
  return `<details class="rsec" ${open ? "open" : ""}><summary>${title}</summary><div class="rbody">${body}</div></details>`;
}

function renderRail(u: Unit, graph: Graph, hit: CardHit | undefined): string {
  const card = hit?.card;
  const linkify = (t: string) => linkifySymbols(t, graph.units, u.id);
  if (!card) {
    return `<div class="rbody"><p class="dim">Not explained yet. Ask your AI to write a card.</p>${renderReach(graph, u)}</div>`;
  }
  const out: string[] = [`<div class="rbody">${renderReach(graph, u)}</div>`];
  out.push(
    section(
      "Brief",
      `<p>${linkify(card.summary)}</p>
       ${card.effects?.length ? `<div class="dim small">Effects: ${card.effects.map(esc).join(", ")}</div>` : ""}
       ${card.gotchas.map((g) => `<div class="callout">${icon("stale")}<span>${linkify(g)}</span></div>`).join("")}
       ${renderUnverified(card, u, graph)}
       ${hit?.status === "stale" ? `<div class="dim small">Code changed since this was explained.</div>` : ""}`,
    ),
  );
  if (card.inputs?.length) {
    out.push(section("Inputs", `<dl class="kv">${card.inputs.map((i) => `<dt>${esc(i.name)}</dt><dd>${linkify(i.note)}<span class="dim"> · ${esc(i.source)}</span></dd>`).join("")}</dl>`));
  }
  if (card.outputs || card.sideEffects.length) {
    out.push(
      section(
        "Outputs and effects",
        `${card.outputs ? `<p><span class="mono">${esc(card.outputs.type)}</span>. ${linkify(card.outputs.description)}</p>` : ""}
         ${card.sideEffects.length ? `<ul>${card.sideEffects.map((e) => `<li>${linkify(e)}</li>`).join("")}</ul>` : ""}`,
      ),
    );
  }
  if (card.relations.length) {
    out.push(
      section(
        `Relations · ${card.relations.length}`,
        `<ul>${card.relations.map((r) => `<li>${r.role === "calls" ? "calls" : "called by"} <button class="link" data-unit-id="${esc(r.unit)}">${esc(r.unit)}</button>: ${linkify(r.note)}</li>`).join("")}</ul>`,
        false,
      ),
    );
  }
  out.push(
    section(
      "More",
      `<h4>Purpose</h4><p>${linkify(card.purpose)}</p><h4>Problem solved</h4><p>${linkify(card.problemSolved)}</p>
       <h4>Why this risk level</h4><p>${linkify(card.criticalityReason)}</p><div class="dim small">Confidence ${Math.round(card.confidence * 100)}%</div>`,
      false,
    ),
  );
  return out.join("");
}

export function renderHtml(
  u: Unit,
  graph: Graph,
  hit: CardHit | undefined,
  state: ViewState,
): string {
  const nonce = crypto.randomBytes(16).toString("hex");
  const risk = describeRisk(graph, u);
  const action = primaryAction(hit?.status);
  const canvas = renderFlow({ graph, flowDirection: state.flowDirection, getCard: state.getCard }, u);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">${DOCK_CSS}${CSS}</style></head><body data-key="${esc(u.id)}${state.flowDirection}">
<div class="tb">
  <button class="ibtn" data-act="back" title="Back (Alt+Left)" ${state.canBack ? "" : "disabled"}>${icon("back")}</button>
  <button class="ibtn" data-act="forward" title="Forward (Alt+Right)" ${state.canForward ? "" : "disabled"}>${icon("fwd")}</button>
  <span class="grow"></span>
  ${action ? `<button class="btn" data-act="ask">${icon("spark")} ${action.label}</button>` : ""}
  <button class="ibtn" data-act="copyMd" title="Copy as Markdown">${icon("copy")}</button>
  <button class="ibtn" data-act="jump" title="Go to source">${icon("jump")}</button>
</div>
<div class="hd">
  <div class="t"><span class="mono">${esc(u.qualifiedName)}</span><small>${esc(u.kind)} · ${esc(u.path)}:${u.startLine + 1} · ${u.endLine - u.startLine + 1} lines</small></div>
  <div class="risk risk-${risk.level}">${icon("blast")}<span><b>${esc(risk.lead)}</b> ${esc(risk.rest)}</span></div>
</div>
<div class="split">
  <div class="canvas" data-keep>${canvas}</div>
  <aside class="rail"><div class="scroll" data-keep>${renderRail(u, graph, hit)}</div>
    <form class="ask" id="ask"><div class="box"><input id="q" type="text" placeholder="Ask ${esc(state.aiLabel)} about ${esc(u.name)}" aria-label="Ask about ${esc(u.name)}"><button class="ibtn" type="submit" title="Send">${icon("send")}</button></div>
    <span class="dim small">Answers come back as a saved card. <button type="button" class="link" data-act="paste">Paste answer</button></span></form>
  </aside>
</div>
<script nonce="${nonce}">
const vs = acquireVsCodeApi();
const post = (m) => vs.postMessage(m);
${KEEP_STATE_JS}
document.addEventListener("click", (e) => {
  const sym = e.target.closest("[data-unit-id]");
  if (sym) return post({ type: "selectUnit", unitId: sym.dataset.unitId });
  const el = e.target.closest("[data-act]");
  if (!el || el.disabled) return;
  const a = el.dataset.act;
  if (a === "select") post({ type: "selectUnit", unitId: el.dataset.id });
  else if (a === "dir") post({ type: "setFlowDirection", direction: el.dataset.dir });
  else if (a === "copyMd") post({ type: "copyMarkdown" });
  else if (a === "explainMissing") post({ type: "explainMissingFlow" });
  else post({ type: a });
});
document.getElementById("ask").addEventListener("submit", (e) => {
  e.preventDefault();
  const i = document.getElementById("q");
  if (i.value.trim()) { post({ type: "followUp", question: i.value.trim() }); i.value = ""; i.dispatchEvent(new Event("input")); }
});
document.addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLInputElement;
  if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); post({ type: "back" }); }
  else if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); post({ type: "forward" }); }
  else if (e.key === "/" && !typing) { e.preventDefault(); document.getElementById("q").focus(); }
  else if ((e.key === "Enter" || e.key === " ") && e.target.closest && e.target.closest(".nd")) { e.preventDefault(); e.target.closest(".nd").dispatchEvent(new MouseEvent("click", { bubbles: true })); }
});
</script></body></html>`;
}

const CSS = `
body{overflow:hidden}
.tb{display:flex;align-items:center;gap:4px;padding:4px 10px;border-bottom:1px solid var(--edge);flex:none;flex-wrap:wrap}
.tb .tabs{padding:0}
.tb .grow{flex:1}
.tb .btn{margin:0 6px 0 0}
.hd{padding:12px 16px 10px;display:grid;gap:6px;border-bottom:1px solid var(--edge);flex:none}
.hd .t{font-weight:600;font-size:calc(var(--vscode-font-size)*1.25);display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
.hd .t small{font:var(--vscode-font-size) var(--vscode-font-family);color:var(--dim);font-weight:400;overflow-wrap:anywhere}
.split{flex:1;display:grid;grid-template-columns:minmax(0,1fr) 340px;min-height:0}
.canvas{overflow:auto;padding:8px 12px}
.rail{border-left:1px solid var(--edge);display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--vscode-sideBar-background)}
.rsec>summary{padding:4px 12px;font-size:calc(var(--vscode-font-size)*.85);text-transform:uppercase;letter-spacing:.03em;font-weight:700;background:color-mix(in srgb,var(--vscode-foreground) 4%,transparent);border-top:1px solid var(--edge);cursor:pointer}
.rsec:first-child>summary{border-top:0}
.rbody{padding:8px 12px 10px;display:grid;gap:6px}
.rbody p{margin:0}.rbody ul{margin:0;padding-left:16px;display:grid;gap:3px}
.rbody h4{margin:4px 0 0;font-size:inherit;color:var(--dim);font-weight:600}
.kv{display:grid;grid-template-columns:auto 1fr;gap:3px 12px;margin:0}
.kv dt{color:var(--dim);font-family:var(--vscode-editor-font-family)}.kv dd{margin:0}
button.link{display:inline;text-align:left}
.sym-link{color:var(--acc);display:inline}.sym-link:hover{text-decoration:underline}
@media (max-width:760px){body{overflow:auto}.split{grid-template-columns:1fr}.rail{border-left:0;border-top:1px solid var(--edge)}}
`;

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}
