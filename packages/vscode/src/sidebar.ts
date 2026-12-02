import * as path from "node:path";
import * as vscode from "vscode";
import { computeSignals, detectEntryPoints, findDeadCode, rankHubs, scoreCriticality, type Card, type Graph, type Unit } from "../../engine/src/index.js";
import {
  LENS_LABELS,
  attentionGroups,
  buildFolderTree,
  computeCoverage,
  groupByEffect,
  groupUnitsByFile,
  rankByComplexity,
  type ExplorerFilter,
  type Lens,
  type FileGroup,
  type FolderTreeItem,
  type TreeEntry,
  type UnitEntry,
  type UnitStatus,
  type UnitStatusInfo,
} from "./sidebarCore.js";

export type { ExplorerFilter, FileGroup, Lens, UnitEntry, UnitStatus, UnitStatusInfo };

export interface SidebarDeps {
  isConsented(): boolean;
  getUnits(): Unit[];
  getGraph(): Graph;
  getCard(unit: Unit): Card | undefined;
  getTrail(): Unit[];
  getStatus(unit: Unit): UnitStatusInfo;
  getFolderStatus?(folderPath: string): { role: string; stale: boolean } | undefined;
}

function statusIcon(status: UnitStatus): vscode.ThemeIcon {
  if (status === "explained") return new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed"));
  if (status === "stale") return new vscode.ThemeIcon("warning", new vscode.ThemeColor("editorWarning.foreground"));
  return new vscode.ThemeIcon("circle-outline");
}

/** Click = reveal in the editor and show it in the Inspector dock. */
function revealCommand(unitId: string): vscode.Command {
  return { command: "tracedeck.revealUnit", title: "Show", arguments: [unitId] };
}

class SimpleNode extends vscode.TreeItem {
  constructor(label: string, icon?: vscode.ThemeIcon) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = icon;
  }
}

export class FolderNode extends vscode.TreeItem {
  constructor(public readonly folder: FolderTreeItem, folderSummary?: { role: string; stale: boolean }) {
    super(folder.name, vscode.TreeItemCollapsibleState.Collapsed);
    const staleTag = folder.stale > 0 ? ` · ${folder.stale} stale` : "";
    const roleTag = folderSummary ? ` · ${folderSummary.role}` : "";
    this.description = `${folder.explained}/${folder.total}${staleTag}${roleTag}`;
    this.tooltip = folderSummary ? `${folder.path}\n${folderSummary.role}${folderSummary.stale ? " (stale)" : ""}` : folder.path;
    this.iconPath = vscode.ThemeIcon.Folder;
    this.contextValue = "folder";
  }
}

export class FileNode extends vscode.TreeItem {
  constructor(public readonly group: FileGroup) {
    super(path.basename(group.path), vscode.TreeItemCollapsibleState.Collapsed);
    const staleTag = group.stale > 0 ? ` · ${group.stale} stale` : "";
    this.description = `${group.explained}/${group.total}${staleTag}`;
    this.tooltip = group.path;
    this.iconPath = vscode.ThemeIcon.File;
    this.resourceUri = vscode.Uri.file(group.path);
    this.contextValue = "file";
  }
}

export class UnitNode extends vscode.TreeItem {
  public readonly unit: Unit;

  constructor(entry: UnitEntry, prefix = "") {
    super(entry.unit.name, vscode.TreeItemCollapsibleState.None);
    this.unit = entry.unit;
    this.description = `${prefix}${entry.summary ?? "Unexplained"}`;
    this.tooltip = `${entry.unit.qualifiedName} (${entry.unit.path}:${entry.unit.startLine + 1})\n${entry.summary ?? "Click to inspect or ask AI"}`;
    this.iconPath = statusIcon(entry.status);
    this.command = revealCommand(entry.unit.id);
    this.contextValue = "unit";
  }
}

/** A collapsible bucket of functions (an effect, "Stale", ...). */
class GroupNode extends vscode.TreeItem {
  constructor(label: string, icon: vscode.ThemeIcon, public readonly children: UnitNode[]) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.description = String(children.length);
    this.iconPath = icon;
  }
}

function toTreeNode(entry: TreeEntry, getFolderStatus?: SidebarDeps["getFolderStatus"]): vscode.TreeItem {
  return entry.kind === "folder" ? new FolderNode(entry, getFolderStatus?.(entry.path)) : new FileNode(entry.group);
}

export class ExplorerProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private filter: ExplorerFilter = "all";
  private lens: Lens = "files";
  private view: vscode.TreeView<vscode.TreeItem> | undefined;

  constructor(private readonly deps: SidebarDeps) {}

  attachView(view: vscode.TreeView<vscode.TreeItem>): void {
    this.view = view;
    this.syncView();
  }

  refresh(): void {
    this.syncView();
    this.emitter.fire();
  }

  getLens(): Lens {
    return this.lens;
  }

  setLens(lens: Lens): void {
    this.lens = lens;
    void vscode.commands.executeCommand("setContext", "tracedeck.lens", lens);
    this.refresh();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getFilter(): ExplorerFilter {
    return this.filter;
  }

  setFilter(filter: ExplorerFilter): void {
    this.filter = filter;
    this.refresh();
  }

  private syncView(): void {
    if (!this.view) return;
    const units = this.deps.getUnits();
    const cov = computeCoverage(units, (u) => this.deps.getStatus(u));
    this.view.description = this.lens === "files" && this.filter !== "all" ? `${LENS_LABELS.files} · ${this.filter}` : LENS_LABELS[this.lens];
    this.view.message = cov.total
      ? `${cov.explained} of ${cov.total} explained${cov.stale ? ` · ${cov.stale} stale` : ""}`
      : undefined;
  }

  private entry(u: Unit): UnitEntry {
    const info = this.deps.getStatus(u);
    return { unit: u, status: info.status, summary: info.summary };
  }

  private units(list: Unit[], prefix: (u: Unit) => string = () => ""): UnitNode[] {
    return list.map((u) => new UnitNode(this.entry(u), prefix(u)));
  }

  private empty(text: string): vscode.TreeItem[] {
    return [new SimpleNode(text, new vscode.ThemeIcon("info"))];
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element instanceof GroupNode) return element.children;
    if (element instanceof FolderNode) {
      return element.folder.children.map((c) => toTreeNode(c, this.deps.getFolderStatus));
    }
    if (element instanceof FileNode) {
      return element.group.units.map((entry) => new UnitNode(entry));
    }
    if (!this.deps.isConsented()) return []; // lets the welcome view show its Enable button
    const units = this.deps.getUnits();
    const graph = this.deps.getGraph();
    switch (this.lens) {
      case "hotspots": {
        const hubs = rankHubs(graph, 25);
        if (!hubs.length) return this.empty("No functions call each other yet");
        const callers = new Map(hubs.map((h) => [h.unit.id, h.callers]));
        return this.units(hubs.map((h) => h.unit), (u) => `${callers.get(u.id)} callers · `);
      }
      case "entries": {
        const entries = detectEntryPoints(graph, units, 40);
        if (!entries.length) return this.empty("No entry points detected");
        const why = new Map(entries.map((e) => [e.unit.id, e.reason]));
        return this.units(entries.map((e) => e.unit), (u) => `${why.get(u.id)} · `);
      }
      case "unused": {
        const dead = findDeadCode(graph);
        const out: vscode.TreeItem[] = [];
        if (dead.unreferencedInternal.length) out.push(new GroupNode("Nothing calls these", new vscode.ThemeIcon("circle-slash"), this.units(dead.unreferencedInternal.slice(0, 300))));
        if (dead.unusedExports.length) out.push(new GroupNode("Exported, never called here", new vscode.ThemeIcon("export"), this.units(dead.unusedExports.slice(0, 300))));
        return out.length ? out : this.empty("Every function is called somewhere");
      }
      case "effects": {
        const buckets = groupByEffect(units, graph, (u) => this.deps.getStatus(u), (u) => this.deps.getCard(u));
        if (!buckets.length) return this.empty("No database, network, filesystem or auth effects found");
        return buckets.map((b) => new GroupNode(b.effect, new vscode.ThemeIcon("symbol-event"), this.units(b.units.map((x) => x.unit))));
      }
      case "attention": {
        const g = attentionGroups(units, (u) => this.deps.getStatus(u), (u) => scoreCriticality(computeSignals(u, graph)).level);
        const out: vscode.TreeItem[] = [];
        if (g.stale.length) out.push(new GroupNode("Stale: code changed since explained", new vscode.ThemeIcon("warning", new vscode.ThemeColor("editorWarning.foreground")), this.units(g.stale)));
        if (g.risky.length) out.push(new GroupNode("High risk, unexplained", new vscode.ThemeIcon("flame", new vscode.ThemeColor("errorForeground")), this.units(g.risky)));
        return out.length ? out : this.empty("Nothing needs attention");
      }
      case "complexity": {
        const items = rankByComplexity(units);
        if (!items.length) return this.empty("No nested loops, N+1, or allocation hotspots found");
        const desc = new Map(items.map((x) => [x.unit.id, `${x.report.estimatedTime}${x.report.perfFlags.length ? ` · ${x.report.perfFlags.join(", ")}` : ""} · `]));
        return this.units(items.map((x) => x.unit), (u) => desc.get(u.id) ?? "");
      }
      case "recent": {
        const trail = this.deps.getTrail();
        return trail.length ? this.units(trail) : this.empty("Functions you open will show up here");
      }
      default:
        break;
    }
    const groups = groupUnitsByFile(units, (u) => this.deps.getStatus(u), this.filter);
    if (groups.length === 0) {
      return this.empty(this.filter === "all" ? "No indexed files yet" : `No ${this.filter} units`);
    }
    return buildFolderTree(groups).map((c) => toTreeNode(c, this.deps.getFolderStatus));
  }
}
