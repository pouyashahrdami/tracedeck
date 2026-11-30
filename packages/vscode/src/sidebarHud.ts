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
import {
  computeCoverage,
  groupByEffect,
  searchUnits,
  type ExplorerFilter,
  type UnitStatusInfo,
} from "./sidebarCore.js";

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
  onExplainFolderFunctions?(folderPath: string): void;
  onExplainTopHubs(): void;
}

type HudTab = "start" | "effects" | "recent";

const ICON = {
  search: `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14" stroke-linecap="round"/></svg>`,
  spark: `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1l1.7 4.3L14 7l-4.3 1.7L8 13l-1.7-4.3L2 7l4.3-1.7L8 1z"/></svg>`,
  graph: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="3" cy="8" r="2"/><circle cx="13" cy="4" r="2"/><circle cx="13" cy="12" r="2"/><path d="M5 7.2L11 4.8M5 8.8L11 11.2"/></svg>`,
  flow: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 3v10M3 8h6l2-3m-2 3l2 3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  folder: `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 4.5A1.5 1.5 0 013.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0114 6v5.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5v-7z"/></svg>`,
};

function critBadge(u: Unit, graph: Graph): { level: "HIGH" | "MEDIUM" | "LOW"; cls: string } {
  const { level } = scoreCriticality(computeSignals(u, graph));
  const cls = level === "HIGH" ? "crit-high" : level === "MEDIUM" ? "crit-med" : "crit-low";
  return { level, cls };
}

export class SidebarHudProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private tab: HudTab = "start";
  private searchQuery = "";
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
        } else if (type === "setTab" && (msg.tab === "start" || msg.tab === "effects" || msg.tab === "recent")) {
          this.tab = msg.tab;
          this.refresh();
        } else if (type === "search" && typeof msg.query === "string") {
          this.searchQuery = msg.query;
          void webviewView.webview.postMessage({
            type: "searchResults",
            query: this.searchQuery,
            html: this.renderSearchResults(this.searchQuery),
          });
        } else if (type === "ask" && typeof msg.id === "string") this.deps.onAsk(msg.id);
        else if (type === "inspect" && typeof msg.id === "string") this.deps.onInspect(msg.id);
        else if (type === "traceFlow" && typeof msg.id === "string") this.deps.onTraceFlow(msg.id);
        else if (type === "jump" && typeof msg.id === "string") {
          const u = this.deps.getUnits().find((x) => x.id === msg.id);
          if (u) this.deps.onJump(u);
        } else if (type === "explainFile" && typeof msg.path === "string") this.deps.onExplainFile(msg.path);
        else if (type === "explainFolder" && typeof msg.path === "string") this.deps.onExplainFolder?.(msg.path);
        else if (type === "explainFolderFunctions" && typeof msg.path === "string") this.deps.onExplainFolderFunctions?.(msg.path);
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

  private renderSearchResults(query: string): string {
    const q = query.trim();
    if (!q) return "";
    const units = this.deps.getUnits();
    const graph = this.deps.getGraph();
    const hits = searchUnits(
      units,
      q,
      (u) => this.deps.getStatus(u),
      graph,
      (u) => {
        const c = this.deps.getCard(u)?.card;
        const sig = computeSignals(u, graph);
        return [...(c?.effects ?? []), ...sig.sensitive];
      },
      30,
    );
    if (hits.length === 0) {
      return `<div class="empty-state">No symbols matching <code>${esc(q)}</code></div>`;
    }
    return `
      <div class="section-head"><span>MATCHES (${hits.length})</span></div>
      <div class="list">
        ${hits
          .map((h) => {
            const cls = h.critLevel === "HIGH" ? "crit-high" : h.critLevel === "MEDIUM" ? "crit-med" : "crit-low";
            const statusDot =
              h.status === "explained" ? "dot-ok" : h.status === "stale" ? "dot-stale" : "dot-none";
            return `
              <div class="list-row ${cls}-border">
                <div class="row-between">
                  <button class="sym-btn" data-act="inspect" data-id="${esc(h.unit.id)}">
                    <span class="status-dot ${statusDot}"></span>
                    <span class="mono bold">${esc(h.unit.name)}</span>
                  </button>
                  <div class="row-actions">
                    <span class="meta-num">${h.callers}← ${h.callees}→</span>
                    <button class="icon-btn" data-act="ask" data-id="${esc(h.unit.id)}" title="Ask AI">${ICON.spark}</button>
                  </div>
                </div>
                <div class="row-sub">${esc(h.unit.path)}:${h.unit.startLine + 1}</div>
                ${h.summary ? `<div class="row-sum">${esc(h.summary)}</div>` : ""}
              </div>`;
          })
          .join("")}
      </div>`;
  }

  private renderHtml(): string {
    const aiLabel = AI_TARGET_LABELS[getConfiguredAiTarget()];
    if (!this.deps.isConsented()) {
      return wrapHtml(`
        <div class="onboard">
          <div class="onboard-title">TraceDeck</div>
          <p class="muted">Index symbols locally and generate explanations with your own AI. Zero edits to source files.</p>
          <div class="actions">
            <button class="btn primary" data-msg="enable">Enable TraceDeck</button>
            <button class="btn" data-msg="installSkill">Install Skill</button>
          </div>
          <div class="row-between mt10">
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
          <span class="cov-text"><strong class="num">${cov.explained}</strong><span class="muted">/${cov.total}</span> <span class="cov-pct">(${cov.percent}%)</span></span>
          <button class="pill" data-msg="pickAiTarget" title="Switch AI Assistant">${esc(aiLabel)} ▾</button>
        </div>
        <div class="bar">
          <span class="bar-ok" style="width:${explainedW}%"></span>
          <span class="bar-stale" style="width:${staleW}%"></span>
        </div>
        <div class="search-box">
          <span class="search-icon">${ICON.search}</span>
          <input id="hudSearch" type="text" value="${esc(this.searchQuery)}" placeholder="Search (try effect:db path:src/)" />
          <button id="clearSearch" class="clear-btn ${this.searchQuery ? "" : "hidden"}" title="Clear">×</button>
        </div>
        <div class="filters">
          ${(["all", "explained", "stale", "unexplained"] as const)
            .map((f) => {
              const label =
                f === "all"
                  ? "All"
                  : f === "explained"
                    ? `Done ${cov.explained}`
                    : f === "stale"
                      ? `Stale ${cov.stale}`
                      : `Todo ${cov.unexplained}`;
              return `<button class="chip ${filter === f ? "active" : ""}" data-filter="${f}">${label}</button>`;
            })
            .join("")}
        </div>
      </div>
    `;

    const hasSearch = this.searchQuery.trim().length > 0;
    const searchHtml = hasSearch ? this.renderSearchResults(this.searchQuery) : "";
    const ctx = this.deps.getActiveContext();
    const folderStrip = ctx.filePath ? this.renderScopeRow(ctx.filePath) + this.renderFolderStrip(ctx.filePath) : "";
    const nowViewing = this.renderNowViewing(units, graph);
    const tabs = this.renderTabs(units, graph);

    return wrapHtml(`
      ${header}
      <div id="searchResults" aria-live="polite" class="${hasSearch ? "" : "hidden"}">${searchHtml}</div>
      <div id="mainHud" class="${hasSearch ? "hidden" : ""}">${folderStrip}${nowViewing}${tabs}</div>
    `);
  }

  /** Batch asks: every function in the open file, or in its folder. */
  private renderScopeRow(filePath: string): string {
    const folderPath = path.posix.dirname(filePath.replace(/\\/g, "/"));
    return `
      <div class="scope-row">
        <span class="muted">${ICON.spark} Ask AI for all functions in</span>
        <button class="text-btn" data-act="explainFile" data-path="${esc(filePath)}">this file</button>
        ${folderPath && folderPath !== "." ? `<button class="text-btn" data-act="explainFolderFunctions" data-path="${esc(folderPath)}">this folder</button>` : ""}
      </div>
    `;
  }

  private renderFolderStrip(filePath: string): string {
    const folderPath = path.posix.dirname(filePath.replace(/\\/g, "/"));
    if (!folderPath || folderPath === ".") return "";
    const info = this.deps.getFolderCard?.(folderPath);
    const staleTag = info?.status === "stale" ? `<span class="badge-warn">Stale</span>` : "";
    return `
      <div class="folder-strip">
        <div class="row-between">
          <span class="folder-name">${ICON.folder} <span class="mono">${esc(folderPath)}</span></span>
          ${
            !info || info.status === "stale"
              ? `<button class="text-btn" data-act="explainFolder" data-path="${esc(folderPath)}">${ICON.spark} Explain</button>`
              : ""
          }
        </div>
        ${info ? `<div class="folder-role">${staleTag} ${esc(info.role)}</div>` : ""}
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
      const sig = `(${(u.params ?? []).join(", ")})${u.returnType ? `: ${u.returnType}` : ""}`;

      const primaryBtn = !rec
        ? `<button class="btn primary" data-act="ask" data-id="${esc(u.id)}">${ICON.spark} Ask AI</button>`
        : isStale
          ? `<button class="btn warn" data-act="ask" data-id="${esc(u.id)}">${ICON.spark} Re-ask</button>`
          : `<button class="btn primary" data-act="inspect" data-id="${esc(u.id)}">${ICON.graph} Inspect</button>`;

      const secondaryBtn =
        !rec || isStale
          ? `<button class="btn" data-act="inspect" data-id="${esc(u.id)}">${ICON.graph} Graph</button>`
          : `<button class="btn" data-act="ask" data-id="${esc(u.id)}">${ICON.spark} Refresh</button>`;

      const body = rec
        ? `<p class="summary">${esc(rec.card.summary)}</p>
           ${rec.card.effects?.length ? `<div class="pills">${rec.card.effects.slice(0, 4).map((e) => `<span class="tag">${esc(e)}</span>`).join("")}</div>` : ""}
           ${rec.card.gotchas.length ? `<div class="gotcha"><strong>Gotcha:</strong> ${esc(rec.card.gotchas[0]!)}</div>` : ""}`
        : `<p class="muted small">Unexplained unit. Generate a card with your AI or trace its call graph.</p>`;

      const relChips = (list: Unit[], label: string) =>
        list.length === 0
          ? ""
          : `<div class="rel-row"><span class="rel-label">${label} (${list.length})</span>${list
              .slice(0, 4)
              .map((x) => `<button class="link-chip" data-act="jump" data-id="${esc(x.id)}" title="${esc(x.path)}">${esc(x.name)}</button>`)
              .join("")}${list.length > 4 ? `<span class="muted small">+${list.length - 4}</span>` : ""}</div>`;

      return `
        <div class="section">
          <div class="section-head"><span>ACTIVE UNIT</span><span class="crit ${crit.cls}">${crit.level}</span></div>
          <div class="focus-card ${crit.cls}-border">
            <div class="row-between">
              <div class="fn-title mono">${esc(u.name)}</div>
              ${isStale ? `<span class="badge-warn">Stale</span>` : rec ? `<span class="badge-ok">Fresh</span>` : ""}
            </div>
            <div class="sig-line mono">${esc(sig)}</div>
            <div class="row-sub">${esc(path.basename(u.path))}:${u.startLine + 1}</div>
            ${body}
            ${relChips(callers, "← In")}
            ${relChips(callees, "→ Out")}
            <div class="actions">${primaryBtn}${secondaryBtn}<button class="btn" data-act="traceFlow" data-id="${esc(u.id)}" title="Trace execution flow">${ICON.flow} Flow</button></div>
          </div>
        </div>
      `;
    }

    if (ctx.filePath) {
      const fileUnits = units.filter((u) => u.path === ctx.filePath).sort((a, b) => a.startLine - b.startLine);
      if (fileUnits.length > 0) {
        const list = fileUnits
          .slice(0, 14)
          .map((u) => {
            const info = this.deps.getStatus(u);
            const crit = critBadge(u, graph);
            const dot = info.status === "explained" ? "dot-ok" : info.status === "stale" ? "dot-stale" : "dot-none";
            return `
              <div class="mini-row ${crit.cls}-border" data-act="jump" data-id="${esc(u.id)}">
                <span class="status-dot ${dot}"></span>
                <span class="mini-name mono">${esc(u.name)}</span>
                <span class="mini-sum">${esc(info.summary ?? "Unexplained")}</span>
              </div>
            `;
          })
          .join("");
        return `
          <div class="section">
            <div class="section-head">
              <span>FILE UNITS (${fileUnits.length})</span>
              <button class="text-btn" data-act="explainFile" data-path="${esc(ctx.filePath)}">${ICON.spark} Explain File</button>
            </div>
            <div class="mini-list">${list}</div>
            ${fileUnits.length > 14 ? `<div class="muted small mt6">+${fileUnits.length - 14} more in Explorer</div>` : ""}
          </div>
        `;
      }
    }

    return `
      <div class="section">
        <div class="section-head"><span>ACTIVE UNIT</span></div>
        <div class="empty-state">Place cursor inside a function in TS, JS, Python, or SQL, or run &quot;TraceDeck: Search functions&quot;.</div>
      </div>
    `;
  }

  private renderTabs(units: Unit[], graph: Graph): string {
    let body = "";

    if (this.tab === "start") {
      const entries = detectEntryPoints(graph, units, 5);
      const entryHtml = entries.length
        ? `<div class="sub-label">ENTRY POINTS</div>
           <div class="list mb10">${entries
             .map(
               (e) => `
               <div class="list-row">
                 <div class="row-between">
                   <button class="sym-btn" data-act="jump" data-id="${esc(e.unit.id)}">
                     <span class="tag">${esc(e.reason)}</span>
                     <span class="mono bold">${esc(e.unit.name)}</span>
                   </button>
                   <button class="icon-btn" data-act="traceFlow" data-id="${esc(e.unit.id)}" title="Trace Flow">${ICON.flow}</button>
                 </div>
                 <div class="row-sub">${esc(path.basename(e.unit.path))}:${e.unit.startLine + 1}</div>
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
              const dot = info.status === "explained" ? "dot-ok" : info.status === "stale" ? "dot-stale" : "dot-none";
              return `
                <div class="list-row ${crit.cls}-border">
                  <div class="row-between">
                    <button class="sym-btn" data-act="inspect" data-id="${esc(h.unit.id)}">
                      <span class="status-dot ${dot}"></span>
                      <span class="mono bold">${esc(h.unit.name)}</span>
                    </button>
                    <div class="row-actions">
                      <span class="meta-num">${h.callers}← ${h.callees}→</span>
                      <button class="icon-btn" data-act="ask" data-id="${esc(h.unit.id)}" title="Ask AI">${ICON.spark}</button>
                    </div>
                  </div>
                  <div class="row-sub">${esc(path.basename(h.unit.path))}:${h.unit.startLine + 1}</div>
                  ${info.summary ? `<div class="row-sum">${esc(info.summary)}</div>` : ""}
                </div>
              `;
            })
            .join("")
        : `<div class="empty-state">No cross-unit call hubs indexed yet.</div>`;

      body = `
        ${entryHtml}
        <div class="row-between mb6">
          <span class="sub-label" style="margin:0">TOP HUBS</span>
          ${hasPending ? `<button class="text-btn" data-msg="explainTopHubs">${ICON.spark} Explain Top</button>` : ""}
        </div>
        <div class="list">${items}</div>
      `;
    } else if (this.tab === "effects") {
      const buckets = groupByEffect(units, graph, (u) => this.deps.getStatus(u), (u) => this.deps.getCard(u)?.card);
      body = buckets.length
        ? buckets
            .map(
              (b, idx) => `
              <details class="effect-group" ${idx === 0 ? "open" : ""}>
                <summary class="effect-head">
                  <span class="mono">${esc(b.effect)}</span>
                  <span class="meta-num">${b.units.length}</span>
                </summary>
                <div class="list mt6">
                  ${b.units
                    .slice(0, 12)
                    .map((item) => {
                      const cls = item.critLevel === "HIGH" ? "crit-high" : item.critLevel === "MEDIUM" ? "crit-med" : "crit-low";
                      const dot = item.status === "explained" ? "dot-ok" : item.status === "stale" ? "dot-stale" : "dot-none";
                      return `
                        <div class="list-row ${cls}-border">
                          <div class="row-between">
                            <button class="sym-btn" data-act="inspect" data-id="${esc(item.unit.id)}">
                              <span class="status-dot ${dot}"></span>
                              <span class="mono bold">${esc(item.unit.name)}</span>
                            </button>
                            <button class="icon-btn" data-act="jump" data-id="${esc(item.unit.id)}" title="Jump to source">↗</button>
                          </div>
                          <div class="row-sub">${esc(path.basename(item.unit.path))}:${item.unit.startLine + 1}</div>
                        </div>`;
                    })
                    .join("")}
                  ${b.units.length > 12 ? `<div class="muted small">+${b.units.length - 12} more — use Search above</div>` : ""}
                </div>
              </details>`,
            )
            .join("")
        : `<div class="empty-state">No DB, network, auth, or filesystem effects detected yet.</div>`;
    } else {
      const trail = this.deps.getTrail().slice(0, 12);
      body = trail.length
        ? `<div class="list">${trail
            .map((u) => {
              const info = this.deps.getStatus(u);
              const crit = critBadge(u, graph);
              const dot = info.status === "explained" ? "dot-ok" : info.status === "stale" ? "dot-stale" : "dot-none";
              return `
                <div class="list-row ${crit.cls}-border">
                  <div class="row-between">
                    <button class="sym-btn" data-act="inspect" data-id="${esc(u.id)}">
                      <span class="status-dot ${dot}"></span>
                      <span class="mono bold">${esc(u.name)}</span>
                    </button>
                    <span class="meta-num">${esc(path.basename(u.path))}:${u.startLine + 1}</span>
                  </div>
                  ${info.summary ? `<div class="row-sum">${esc(info.summary)}</div>` : ""}
                </div>
              `;
            })
            .join("")}</div>`
        : `<div class="empty-state">Functions you inspect appear here.</div>`;
    }

    return `
      <div class="section">
        <div class="tabs">
          <button class="tab ${this.tab === "start" ? "active" : ""}" data-tab="start">Start</button>
          <button class="tab ${this.tab === "effects" ? "active" : ""}" data-tab="effects">Effects</button>
          <button class="tab ${this.tab === "recent" ? "active" : ""}" data-tab="recent">Recent</button>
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
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 10px 10px 16px; margin: 0; }
  .mono { font-family: var(--vscode-editor-font-family); }
  button, input, textarea, select { font-family: inherit; } /* webviews do not inherit the UI font on form controls by default */
  .bold { font-weight: 600; }
  .num { font-variant-numeric: tabular-nums; }
  .hidden { display: none !important; }
  .header { padding-bottom: 10px; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2)); }
  .row-between { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .cov-text { font-size: calc(var(--vscode-font-size) * 0.923); }
  .cov-pct { color: var(--vscode-descriptionForeground); font-size: calc(var(--vscode-font-size) * 0.846); }
  .bar { height: 3px; background: var(--vscode-editorWidget-border, rgba(128,128,128,0.2)); border-radius: 2px; overflow: hidden; display: flex; margin: 6px 0 8px; }
  .bar-ok { background: var(--vscode-testing-iconPassed); height: 100%; }
  .bar-stale { background: var(--vscode-editorWarning-foreground); height: 100%; }
  .search-box { position: relative; display: flex; align-items: center; margin-bottom: 7px; }
  .search-icon { position: absolute; left: 8px; color: var(--vscode-descriptionForeground); display: inline-flex; pointer-events: none; }
  #hudSearch { width: 100%; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.28)); border-radius: 4px; padding: 4px 24px 4px 26px; font-size: calc(var(--vscode-font-size) * 0.923); outline: none; }
  #hudSearch:focus { border-color: var(--vscode-focusBorder); }
  .clear-btn { position: absolute; right: 5px; background: none; border: none; color: var(--vscode-descriptionForeground); cursor: pointer; font-size: calc(var(--vscode-font-size) * 1.077); line-height: 1; padding: 2px 4px; }
  .filters, .pills, .actions, .tabs { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip, .pill, .link-chip { background: var(--vscode-editorWidget-background); color: var(--vscode-foreground); border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25)); border-radius: 4px; padding: 2px 7px; font-size: calc(var(--vscode-font-size) * 0.846); cursor: pointer; }
  .chip:hover, .pill:hover, .link-chip:hover { border-color: var(--vscode-focusBorder); }
  .chip.active { border-color: var(--vscode-focusBorder); background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  .section { margin-top: 12px; }
  .section-head { display: flex; align-items: center; justify-content: space-between; font-size: calc(var(--vscode-font-size) * 0.769); font-weight: 600; letter-spacing: 0.6px; color: var(--vscode-descriptionForeground); margin-bottom: 6px; }
  .sub-label { font-size: calc(var(--vscode-font-size) * 0.769); font-weight: 600; letter-spacing: 0.5px; color: var(--vscode-descriptionForeground); margin-bottom: 5px; }
  .folder-strip { margin-top: 10px; padding: 6px 8px; border-left: 2px solid var(--vscode-panel-border, rgba(128,128,128,0.35)); background: rgba(128,128,128,0.05); border-radius: 0 4px 4px 0; }
  .folder-name { display: inline-flex; align-items: center; gap: 5px; font-size: calc(var(--vscode-font-size) * 0.846); color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .folder-role { font-size: calc(var(--vscode-font-size) * 0.846); margin-top: 3px; line-height: 1.35; }
  .focus-card { padding: 8px 9px; border-radius: 4px; background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22)); border-left-width: 3px; }
  .crit-high-border { border-left-color: var(--vscode-charts-red, #e5534b) !important; }
  .crit-med-border { border-left-color: var(--vscode-charts-yellow, #d29922) !important; }
  .crit-low-border { border-left-color: var(--vscode-testing-iconPassed, #3fb950) !important; }
  .fn-title { font-size: calc(var(--vscode-font-size) * 1); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sig-line { font-size: calc(var(--vscode-font-size) * 0.846); color: var(--vscode-descriptionForeground); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .crit { font-size: calc(var(--vscode-font-size) * 0.692); font-weight: 700; padding: 1px 5px; border-radius: 3px; letter-spacing: 0.4px; }
  .crit-high { background: rgba(240, 80, 80, 0.16); color: var(--vscode-errorForeground); }
  .crit-med { background: rgba(235, 180, 50, 0.16); color: var(--vscode-editorWarning-foreground); }
  .crit-low { background: rgba(80, 190, 120, 0.16); color: var(--vscode-testing-iconPassed); }
  .badge-warn { font-size: calc(var(--vscode-font-size) * 0.769); padding: 1px 5px; border-radius: 3px; background: rgba(235, 180, 50, 0.16); color: var(--vscode-editorWarning-foreground); }
  .badge-ok { font-size: calc(var(--vscode-font-size) * 0.769); padding: 1px 5px; border-radius: 3px; background: rgba(80, 190, 120, 0.14); color: var(--vscode-testing-iconPassed); }
  .summary { margin: 7px 0; line-height: 1.45; font-size: calc(var(--vscode-font-size) * 0.923); }
  .gotcha { font-size: calc(var(--vscode-font-size) * 0.846); margin: 6px 0; padding: 5px 7px; border-left: 2px solid var(--vscode-editorWarning-foreground); background: var(--vscode-textBlockQuote-background); }
  .tag { font-size: calc(var(--vscode-font-size) * 0.769); padding: 1px 5px; border-radius: 3px; background: var(--vscode-textCodeBlock-background); color: var(--vscode-descriptionForeground); }
  .rel-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 6px; }
  .rel-label { font-size: calc(var(--vscode-font-size) * 0.769); color: var(--vscode-descriptionForeground); min-width: 36px; }
  .actions { margin-top: 9px; gap: 5px; }
  .btn { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28)); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); padding: 4px 8px; border-radius: 4px; font-size: calc(var(--vscode-font-size) * 0.846); cursor: pointer; }
  .btn.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border-color: transparent; }
  .btn.warn { background: var(--vscode-editorWarning-foreground); color: #111; border-color: transparent; }
  .text-btn { display: inline-flex; align-items: center; gap: 4px; background: none; border: none; color: var(--vscode-textLink-foreground); font-size: calc(var(--vscode-font-size) * 0.846); cursor: pointer; padding: 0; }
  .text-btn:hover { text-decoration: underline; }
  .tabs { border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.22)); margin-bottom: 8px; gap: 12px; }
  .tab { background: none; border: none; border-bottom: 2px solid transparent; color: var(--vscode-descriptionForeground); padding: 5px 0; font-size: calc(var(--vscode-font-size) * 0.923); cursor: pointer; }
  .tab.active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
  .list, .mini-list { display: flex; flex-direction: column; gap: 4px; }
  .list-row { padding: 6px 8px; border-radius: 4px; border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.16)); border-left-width: 2px; background: rgba(128,128,128,0.03); }
  .list-row:hover { background: var(--vscode-list-hoverBackground); }
  .sym-btn { background: none; border: none; color: var(--vscode-foreground); padding: 0; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: calc(var(--vscode-font-size) * 0.923); text-align: left; min-width: 0; overflow: hidden; }
  .sym-btn:hover { color: var(--vscode-textLink-foreground); }
  .status-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
  .dot-ok { background: var(--vscode-testing-iconPassed, #3fb950); }
  .dot-stale { background: var(--vscode-editorWarning-foreground, #d29922); }
  .dot-none { border: 1.5px solid var(--vscode-descriptionForeground); }
  .row-actions { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .meta-num { font-size: calc(var(--vscode-font-size) * 0.769); color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .row-sub { font-size: calc(var(--vscode-font-size) * 0.769); color: var(--vscode-descriptionForeground); margin-top: 2px; }
  .row-sum { font-size: calc(var(--vscode-font-size) * 0.846); margin-top: 3px; line-height: 1.35; color: var(--vscode-foreground); opacity: 0.9; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .icon-btn { background: none; border: none; color: var(--vscode-descriptionForeground); cursor: pointer; display: inline-flex; align-items: center; padding: 2px; border-radius: 3px; }
  .icon-btn:hover { color: var(--vscode-foreground); background: rgba(128,128,128,0.16); }
  .mini-row { display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-left: 2px solid transparent; border-radius: 3px; cursor: pointer; font-size: calc(var(--vscode-font-size) * 0.846); }
  .mini-row:hover { background: var(--vscode-list-hoverBackground); }
  .mini-name { font-weight: 600; white-space: nowrap; }
  .mini-sum { color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .effect-group { margin-bottom: 6px; border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.18)); border-radius: 4px; padding: 5px 7px; }
  .effect-head { display: flex; align-items: center; justify-content: space-between; cursor: pointer; font-size: calc(var(--vscode-font-size) * 0.846); font-weight: 600; list-style: none; }
  .onboard { padding: 12px; border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25)); border-radius: 6px; }
  .onboard-title { font-weight: 700; font-size: calc(var(--vscode-font-size) * 1.077); margin-bottom: 6px; }
  .empty-state { font-size: calc(var(--vscode-font-size) * 0.846); color: var(--vscode-descriptionForeground); padding: 8px 0; }
  .muted { color: var(--vscode-descriptionForeground); }
  .small { font-size: calc(var(--vscode-font-size) * 0.846); }
  .mt6 { margin-top: 6px; }
  .mt10 { margin-top: 10px; }
  button:focus-visible, input:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  .scope-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; font-size: calc(var(--vscode-font-size) * 0.846); }
  .mb6 { margin-bottom: 6px; }
  .mb10 { margin-bottom: 10px; }
</style>
</head>
<body>
${body}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const searchInput = document.getElementById("hudSearch");
  const clearBtn = document.getElementById("clearSearch");
  const searchResults = document.getElementById("searchResults");
  const mainHud = document.getElementById("mainHud");

  let searchTimer;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      const q = searchInput.value;
      clearBtn?.classList.toggle("hidden", !q);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => vscode.postMessage({ type: "search", query: q }), 80);
    });
  }
  const resultButtons = () => [...document.querySelectorAll("#searchResults .sym-btn")];
  searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      const first = resultButtons()[0];
      if (first) { e.preventDefault(); first.focus(); }
    } else if (e.key === "Enter") resultButtons()[0]?.click();
    else if (e.key === "Escape" && searchInput.value) { e.preventDefault(); clearBtn?.click(); }
  });
  searchResults?.addEventListener("keydown", (e) => {
    const list = resultButtons();
    const i = list.indexOf(document.activeElement);
    if (i < 0) return;
    if (e.key === "ArrowDown") { e.preventDefault(); list[Math.min(i + 1, list.length - 1)].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); (i === 0 ? searchInput : list[i - 1])?.focus(); }
    else if (e.key === "Escape") searchInput?.focus();
  });
  clearBtn?.addEventListener("click", () => {
    if (!searchInput) return;
    searchInput.value = "";
    clearBtn.classList.add("hidden");
    vscode.postMessage({ type: "search", query: "" });
    searchInput.focus();
  });

  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m?.type === "searchResults" && searchResults && mainHud) {
      const active = Boolean(m.query && m.query.trim());
      searchResults.innerHTML = active ? m.html : "";
      searchResults.classList.toggle("hidden", !active);
      mainHud.classList.toggle("hidden", active);
    }
  });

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
