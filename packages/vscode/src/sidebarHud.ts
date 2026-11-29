import { randomBytes } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";
import {
  computeSignals,
  detectEntryPoints,
  rankHubs,
  scoreCriticality,
  type Card,
  type Graph,
  type Unit,
} from "../../engine/src/index.js";
import { AI_TARGET_LABELS, getConfiguredAiTarget } from "./aiRouter.js";
import { esc } from "./inspectorCore.js";
import { computeCoverage, type ExplorerFilter, type UnitStatusInfo } from "./sidebarCore.js";

export interface CardLookup {
  card: Card;
  status: "fresh" | "stale";
}

export interface HudDeps {
  isConsented(): boolean;
  getUnits(): Unit[];
  getGraph(): Graph;
  getCard(unit: Unit): CardLookup | undefined;
  getFolderCard?(folderPath: string): { role: string; status: "fresh" | "stale" } | undefined;
  getStatus(unit: Unit): UnitStatusInfo;
  getTrail(): Unit[];
  getFilter(): ExplorerFilter;
  getActiveContext(): { filePath?: string; unit?: Unit };
  onEnable(): void;
  onInstallSkill(): void;
  onPickAiTarget(): void;
  onSetFilter(filter: ExplorerFilter): void;
  onAsk(unitId: string): void;
  onInspect(unitId: string): void;
  onTraceFlow(unitId: string): void;
  onJump(unit: Unit): void;
  onExplainFile(filePath: string): void;
  onExplainFolder?(folderPath: string): void;
  onExplainTopHubs(): void;
}

type HudTab = "start" | "recent";

function critBadge(u: Unit, graph: Graph): { level: "HIGH" | "MEDIUM" | "LOW"; cls: string } {
  const { level } = scoreCriticality(computeSignals(u, graph));
  const cls = level === "HIGH" ? "crit-high" : level === "MEDIUM" ? "crit-med" : "crit-low";
  return { level, cls };
}

export class SidebarHudProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private tab: HudTab = "start";
  private viewDisposables: vscode.Disposable[] = [];

  constructor(private readonly deps: HudDeps) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.disposeView();
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    const validFilters = new Set<ExplorerFilter>(["all", "explained", "stale", "unexplained"]);
    this.viewDisposables.push(
      webviewView.webview.onDidReceiveMessage((raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const msg = raw as Record<string, unknown>;
        const type = typeof msg.type === "string" ? msg.type : "";
        if (type === "enable") this.deps.onEnable();
        else if (type === "installSkill") this.deps.onInstallSkill();
        else if (type === "pickAiTarget") this.deps.onPickAiTarget();
        else if (type === "setFilter" && typeof msg.filter === "string" && validFilters.has(msg.filter as ExplorerFilter)) {
          this.deps.onSetFilter(msg.filter as ExplorerFilter);
        } else if (type === "setTab" && (msg.tab === "start" || msg.tab === "recent")) {
          this.tab = msg.tab;
          this.refresh();
        } else if (type === "ask" && typeof msg.id === "string") this.deps.onAsk(msg.id);
        else if (type === "inspect" && typeof msg.id === "string") this.deps.onInspect(msg.id);
        else if (type === "traceFlow" && typeof msg.id === "string") this.deps.onTraceFlow(msg.id);
        else if (type === "jump" && typeof msg.id === "string") {
          const u = this.deps.getUnits().find((x) => x.id === msg.id);
          if (u) this.deps.onJump(u);
        } else if (type === "explainFile" && typeof msg.path === "string") this.deps.onExplainFile(msg.path);
        else if (type === "explainFolder" && typeof msg.path === "string") this.deps.onExplainFolder?.(msg.path);
        else if (type === "explainTopHubs") this.deps.onExplainTopHubs();
      }),
      webviewView.onDidDispose(() => this.disposeView()),
    );
    this.refresh();
  }

  private disposeView(): void {
    for (const d of this.viewDisposables) d.dispose();
    this.viewDisposables = [];
    this.view = undefined;
  }

  refresh(): void {
    if (!this.view) return;
    this.view.webview.html = this.renderHtml();
  }

  private renderHtml(): string {
    const aiLabel = AI_TARGET_LABELS[getConfiguredAiTarget()];
    if (!this.deps.isConsented()) {
      return wrapHtml(`
        <div class="card onboard">
          <div class="title">Welcome to CodeAtlas</div>
          <p class="muted">Understand any codebase without editing source files. CodeAtlas indexes locally and sends prompts to your chosen AI.</p>
          <div class="actions">
            <button class="btn primary" data-msg="enable">Enable CodeAtlas</button>
            <button class="btn" data-msg="installSkill">Install AI Skill</button>
          </div>
          <div class="row-between mt8">
            <span class="muted small">AI Target</span>
            <button class="pill" data-msg="pickAiTarget">${esc(aiLabel)} ▾</button>
          </div>
        </div>
      `);
    }

    const units = this.deps.getUnits();
    const graph = this.deps.getGraph();
    const cov = computeCoverage(units, (u) => this.deps.getStatus(u));
    const filter = this.deps.getFilter();
    const explainedW = cov.total ? Math.round((cov.explained / cov.total) * 100) : 0;
    const staleW = cov.total ? Math.round((cov.stale / cov.total) * 100) : 0;

    const header = `
      <div class="header">
        <div class="row-between">
          <span class="cov-text"><strong>${cov.explained}</strong>/${cov.total} explained (${cov.percent}%)</span>
          <button class="pill" data-msg="pickAiTarget" title="Switch AI Assistant">${esc(aiLabel)} ▾</button>
        </div>
        <div class="bar">
          <span class="bar-ok" style="width:${explainedW}%"></span>
          <span class="bar-stale" style="width:${staleW}%"></span>
        </div>
        <div class="filters">
          ${(["all", "explained", "stale", "unexplained"] as const)
            .map((f) => {
              const label = f === "all" ? "All" : f === "explained" ? `Explained (${cov.explained})` : f === "stale" ? `Stale (${cov.stale})` : `Unexplained (${cov.unexplained})`;
              return `<button class="chip ${filter === f ? "active" : ""}" data-filter="${f}">${label}</button>`;
            })
            .join("")}
        </div>
      </div>
    `;

    const ctx = this.deps.getActiveContext();
    const folderStrip = ctx.filePath ? this.renderFolderStrip(ctx.filePath) : "";
    const nowViewing = this.renderNowViewing(units, graph);
    const tabs = this.renderTabs(graph);

    return wrapHtml(`${header}${folderStrip}${nowViewing}${tabs}`);
  }

  private renderFolderStrip(filePath: string): string {
    const folderPath = path.posix.dirname(filePath.replace(/\\/g, "/"));
    if (!folderPath || folderPath === ".") return "";
    const info = this.deps.getFolderCard?.(folderPath);
    const staleTag = info?.status === "stale" ? `<span class="stale-pill">Stale</span>` : "";
    return `
      <div class="section">
        <div class="card">
          <div class="row-between">
            <span class="muted small">📁 ${esc(folderPath)}</span>
            ${
              !info || info.status === "stale"
                ? `<button class="pill" data-act="explainFolder" data-path="${esc(folderPath)}">✨ Explain Folder</button>`
                : ""
            }
          </div>
          ${info ? `<div class="small mt8">${staleTag} ${esc(info.role)}</div>` : `<div class="muted small">No folder summary yet.</div>`}
        </div>
      </div>
    `;
  }

  private renderNowViewing(units: Unit[], graph: Graph): string {
    const ctx = this.deps.getActiveContext();
    if (ctx.unit) {
      const u = ctx.unit;
      const rec = this.deps.getCard(u);
      const crit = critBadge(u, graph);
      const callers = graph.callersOf(u.id);
      const callees = graph.calleesOf(u.id);
      const isStale = rec?.status === "stale";

      const primaryBtn = !rec
        ? `<button class="btn primary" data-act="ask" data-id="${esc(u.id)}">✨ Ask AI</button>`
        : isStale
          ? `<button class="btn warn" data-act="ask" data-id="${esc(u.id)}">⚠ Re-ask AI</button>`
          : `<button class="btn primary" data-act="inspect" data-id="${esc(u.id)}">🔍 Open Graph</button>`;

      const secondaryBtn = !rec || isStale
        ? `<button class="btn" data-act="inspect" data-id="${esc(u.id)}">🔍 Graph</button>`
        : `<button class="btn" data-act="ask" data-id="${esc(u.id)}">✨ Re-ask</button>`;

      const body = rec
        ? `<p class="summary">${esc(rec.card.summary)}</p>
           ${rec.card.effects?.length ? `<div class="pills">${rec.card.effects.slice(0, 4).map((e) => `<span class="tag">${esc(e)}</span>`).join("")}</div>` : ""}
           ${rec.card.gotchas.length ? `<div class="gotcha"><strong>Gotcha:</strong> ${esc(rec.card.gotchas[0]!)}</div>` : ""}`
        : `<p class="muted">No explanation card yet. Ask your AI to explain what this function does and why it exists.</p>`;

      const relChips = (list: Unit[], label: string) =>
        list.length === 0
          ? ""
          : `<div class="rel-row"><span class="rel-label">${label} (${list.length}):</span>${list
              .slice(0, 5)
              .map((x) => `<button class="link-chip" data-act="jump" data-id="${esc(x.id)}" title="${esc(x.path)}">${esc(x.name)}</button>`)
              .join("")}${list.length > 5 ? `<span class="muted small">+${list.length - 5}</span>` : ""}</div>`;

      return `
        <div class="section">
          <div class="section-label">NOW VIEWING</div>
          <div class="card">
            <div class="row-between">
              <div class="fn-title">
                <span class="crit ${crit.cls}">${crit.level}</span>
                <strong>${esc(u.name)}</strong>
              </div>
              ${isStale ? `<span class="stale-pill">Stale</span>` : ""}
            </div>
            <div class="muted small">${esc(path.basename(u.path))}:${u.startLine + 1}</div>
            ${body}
            ${relChips(callers, "In")}
            ${relChips(callees, "Out")}
            <div class="actions">${primaryBtn}${secondaryBtn}<button class="btn" data-act="traceFlow" data-id="${esc(u.id)}">Trace Flow</button></div>
          </div>
        </div>
      `;
    }

    if (ctx.filePath) {
      const fileUnits = units.filter((u) => u.path === ctx.filePath).sort((a, b) => a.startLine - b.startLine);
      if (fileUnits.length > 0) {
        const list = fileUnits
          .slice(0, 12)
          .map((u) => {
            const info = this.deps.getStatus(u);
            const crit = critBadge(u, graph);
            return `
              <div class="mini-row" data-act="jump" data-id="${esc(u.id)}">
                <span class="crit ${crit.cls}">${crit.level[0]}</span>
                <span class="mini-name">${esc(u.name)}</span>
                <span class="mini-sum">${esc(info.summary ?? "Unexplained")}</span>
              </div>
            `;
          })
          .join("");
        return `
          <div class="section">
            <div class="section-label">NOW VIEWING FILE</div>
            <div class="card">
              <div class="row-between">
                <strong>${esc(path.basename(ctx.filePath))}</strong>
                <button class="btn primary small-btn" data-act="explainFile" data-path="${esc(ctx.filePath)}">✨ Explain File</button>
              </div>
              <div class="mini-list">${list}</div>
              ${fileUnits.length > 12 ? `<div class="muted small mt8">+${fileUnits.length - 12} more in Codebase Explorer</div>` : ""}
            </div>
          </div>
        `;
      }
    }

    return `
      <div class="section">
        <div class="section-label">NOW VIEWING</div>
        <div class="card muted small">Place your cursor inside a function in a TS, JS, Python, or SQL file to see its live summary and call connections.</div>
      </div>
    `;
  }

  private renderTabs(graph: Graph): string {
    const startTab = this.tab === "start";
    let body = "";

    if (startTab) {
      const entries = detectEntryPoints(graph, this.deps.getUnits(), 5);
      const entryHtml = entries.length
        ? `<div class="section-label mt8">ENTRY POINTS</div>
           <div class="hub-list mb8">${entries
             .map(
               (e) => `
               <div class="hub-card">
                 <div class="row-between">
                   <button class="hub-title" data-act="jump" data-id="${esc(e.unit.id)}">
                     <span class="pill">${esc(e.reason)}</span>
                     <strong>${esc(e.unit.name)}</strong>
                   </button>
                   <button class="icon-btn" data-act="traceFlow" data-id="${esc(e.unit.id)}" title="Trace Flow">⤳</button>
                 </div>
                 <div class="muted small">${esc(path.basename(e.unit.path))}:${e.unit.startLine + 1}</div>
               </div>`,
             )
             .join("")}</div>`
        : "";

      const hubs = rankHubs(graph, 10);
      const hasPending = hubs.some((h) => this.deps.getStatus(h.unit).status !== "explained");
      const items = hubs.length
        ? hubs
            .map((h) => {
              const info = this.deps.getStatus(h.unit);
              const crit = critBadge(h.unit, graph);
              return `
                <div class="hub-card">
                  <div class="row-between">
                    <button class="hub-title" data-act="inspect" data-id="${esc(h.unit.id)}">
                      <span class="crit ${crit.cls}">${crit.level[0]}</span>
                      <strong>${esc(h.unit.name)}</strong>
                    </button>
                    <button class="icon-btn" data-act="ask" data-id="${esc(h.unit.id)}" title="Ask AI">✨</button>
                  </div>
                  <div class="muted small">${h.callers} in · ${h.callees} out · ${esc(path.basename(h.unit.path))}</div>
                  <div class="hub-sum">${esc(info.summary ?? "Unexplained")}</div>
                </div>
              `;
            })
            .join("")
        : `<div class="muted small">No cross-unit call hubs indexed yet.</div>`;

      body = `
        ${entryHtml}
        ${hasPending ? `<button class="btn full mb8" data-msg="explainTopHubs">✨ Explain Top Unexplained Hubs</button>` : ""}
        <div class="hub-list">${items}</div>
      `;
    } else {
      const trail = this.deps.getTrail().slice(0, 10);
      body = trail.length
        ? `<div class="hub-list">${trail
            .map((u) => {
              const info = this.deps.getStatus(u);
              const crit = critBadge(u, graph);
              return `
                <div class="hub-card">
                  <div class="row-between">
                    <button class="hub-title" data-act="inspect" data-id="${esc(u.id)}">
                      <span class="crit ${crit.cls}">${crit.level[0]}</span>
                      <strong>${esc(u.name)}</strong>
                    </button>
                    <span class="muted small">${esc(path.basename(u.path))}:${u.startLine + 1}</span>
                  </div>
                  <div class="hub-sum">${esc(info.summary ?? "Unexplained")}</div>
                </div>
              `;
            })
            .join("")}</div>`
        : `<div class="muted small">Functions you inspect will appear here for quick jumping.</div>`;
    }

    return `
      <div class="section">
        <div class="tabs">
          <button class="tab ${startTab ? "active" : ""}" data-tab="start">Start Here</button>
          <button class="tab ${!startTab ? "active" : ""}" data-tab="recent">Recent</button>
        </div>
        ${body}
      </div>
    `;
  }
}

function wrapHtml(body: string): string {
  const nonce = randomBytes(16).toString("base64");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>
  * { box-sizing: border-box; }
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 10px; margin: 0; }
  .header { margin-bottom: 12px; }
  .row-between { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .cov-text { font-size: 12px; }
  .bar { height: 5px; background: var(--vscode-editorWidget-border); border-radius: 3px; overflow: hidden; display: flex; margin: 6px 0; }
  .bar-ok { background: var(--vscode-testing-iconPassed); height: 100%; }
  .bar-stale { background: var(--vscode-editorWarning-foreground); height: 100%; }
  .filters, .pills, .actions, .tabs { display: flex; flex-wrap: wrap; gap: 4px; }
  .filters { margin-top: 6px; }
  .chip, .pill, .link-chip { background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); border: 1px solid transparent; border-radius: 10px; padding: 2px 7px; font-size: 11px; cursor: pointer; }
  .chip.active { border-color: var(--vscode-focusBorder); background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .section { margin-top: 12px; }
  .section-label { font-size: 10px; font-weight: 600; letter-spacing: 0.6px; color: var(--vscode-descriptionForeground); margin-bottom: 5px; }
  .card { background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-editorWidget-border); border-radius: 6px; padding: 9px; }
  .title { font-weight: 600; font-size: 13px; margin-bottom: 4px; }
  .fn-title { display: flex; align-items: center; gap: 6px; font-size: 13px; overflow: hidden; text-overflow: ellipsis; }
  .crit { font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 4px; }
  .crit-high { background: rgba(240, 80, 80, 0.2); color: var(--vscode-errorForeground); }
  .crit-med { background: rgba(235, 180, 50, 0.2); color: var(--vscode-editorWarning-foreground); }
  .crit-low { background: rgba(80, 190, 120, 0.2); color: var(--vscode-testing-iconPassed); }
  .stale-pill { font-size: 10px; padding: 1px 6px; border-radius: 8px; background: rgba(235, 180, 50, 0.2); color: var(--vscode-editorWarning-foreground); }
  .summary { margin: 6px 0; line-height: 1.4; font-size: 12px; }
  .gotcha { font-size: 11px; margin: 6px 0; padding: 5px 7px; border-left: 2px solid var(--vscode-editorWarning-foreground); background: var(--vscode-textBlockQuote-background); }
  .tag { font-size: 10px; padding: 1px 6px; border-radius: 4px; background: var(--vscode-textCodeBlock-background); }
  .rel-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 5px; }
  .rel-label { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .actions { margin-top: 8px; gap: 6px; }
  .btn { border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); padding: 4px 9px; border-radius: 4px; font-size: 11px; cursor: pointer; }
  .btn.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .btn.warn { background: var(--vscode-editorWarning-foreground); color: #111; }
  .btn.full { width: 100%; }
  .small-btn { padding: 2px 7px; }
  .tabs { border-bottom: 1px solid var(--vscode-editorWidget-border); margin-bottom: 8px; gap: 8px; }
  .tab { background: none; border: none; border-bottom: 2px solid transparent; color: var(--vscode-descriptionForeground); padding: 4px 2px; font-size: 12px; cursor: pointer; }
  .tab.active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
  .hub-list, .mini-list { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
  .hub-card { background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-editorWidget-border); border-radius: 5px; padding: 7px 8px; }
  .hub-title { background: none; border: none; color: var(--vscode-foreground); padding: 0; display: flex; align-items: center; gap: 5px; cursor: pointer; font-size: 12px; text-align: left; }
  .hub-title:hover { text-decoration: underline; }
  .hub-sum { font-size: 11px; margin-top: 3px; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .icon-btn { background: none; border: none; cursor: pointer; font-size: 12px; padding: 0 2px; }
  .mini-row { display: flex; align-items: center; gap: 6px; padding: 3px 4px; border-radius: 4px; cursor: pointer; font-size: 11px; }
  .mini-row:hover { background: var(--vscode-list-hoverBackground); }
  .mini-name { font-weight: 600; white-space: nowrap; }
  .mini-sum { color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .muted { color: var(--vscode-descriptionForeground); }
  .small { font-size: 11px; }
  .mt8 { margin-top: 8px; }
  .mb8 { margin-bottom: 8px; }
</style>
</head>
<body>
${body}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener("click", (e) => {
    const el = e.target.closest("[data-msg], [data-filter], [data-tab], [data-act]");
    if (!el) return;
    if (el.dataset.msg) vscode.postMessage({ type: el.dataset.msg });
    else if (el.dataset.filter) vscode.postMessage({ type: "setFilter", filter: el.dataset.filter });
    else if (el.dataset.tab) vscode.postMessage({ type: "setTab", tab: el.dataset.tab });
    else if (el.dataset.act) vscode.postMessage({ type: el.dataset.act, id: el.dataset.id, path: el.dataset.path });
  });
</script>
</body>
</html>`;
}
