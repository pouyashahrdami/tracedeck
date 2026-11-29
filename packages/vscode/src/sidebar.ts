import * as path from "node:path";
import * as vscode from "vscode";
import { rankHubs, type Graph, type Unit } from "../../engine/src/index.js";
import { AI_TARGET_LABELS, getConfiguredAiTarget } from "./aiRouter.js";
import {
  computeCoverage,
  groupUnitsByFile,
  type ExplorerFilter,
  type FileGroup,
  type UnitEntry,
  type UnitStatus,
  type UnitStatusInfo,
} from "./sidebarCore.js";

export type { ExplorerFilter, FileGroup, UnitEntry, UnitStatus, UnitStatusInfo };

export interface SidebarDeps {
  getUnits(): Unit[];
  getGraph(): Graph;
  getStatus(unit: Unit): UnitStatusInfo;
  getTrail(): Unit[];
}

function statusIcon(status: UnitStatus): vscode.ThemeIcon {
  if (status === "explained") return new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed"));
  if (status === "stale") return new vscode.ThemeIcon("warning", new vscode.ThemeColor("editorWarning.foreground"));
  return new vscode.ThemeIcon("circle-outline");
}

function inspectCommand(unitId: string): vscode.Command {
  return { command: "codeatlas.inspect", title: "Inspect", arguments: [unitId] };
}

class SimpleNode extends vscode.TreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: vscode.ThemeIcon,
    command?: vscode.Command,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.iconPath = icon;
    this.command = command;
  }
}

export class FileNode extends vscode.TreeItem {
  constructor(public readonly group: FileGroup) {
    super(path.basename(group.path), vscode.TreeItemCollapsibleState.Collapsed);
    const dir = path.dirname(group.path);
    const staleTag = group.stale > 0 ? ` · ${group.stale} stale` : "";
    this.description = `${group.explained}/${group.total} explained${staleTag}${dir !== "." ? ` · ${dir}` : ""}`;
    this.tooltip = group.path;
    this.iconPath = vscode.ThemeIcon.File;
    this.resourceUri = vscode.Uri.file(group.path);
    this.contextValue = "file";
  }
}

export class UnitNode extends vscode.TreeItem {
  public readonly unit: Unit;

  constructor(entry: UnitEntry, extraDescription?: string) {
    super(entry.unit.name, vscode.TreeItemCollapsibleState.None);
    this.unit = entry.unit;
    this.description = extraDescription ?? entry.summary ?? "Unexplained";
    this.tooltip = `${entry.unit.qualifiedName} (${entry.unit.path}:${entry.unit.startLine + 1})\n${entry.summary ?? "Click to inspect or ask AI"}`;
    this.iconPath = statusIcon(entry.status);
    this.command = inspectCommand(entry.unit.id);
    this.contextValue = "unit";
  }
}

abstract class BaseTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  protected readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(protected readonly deps: SidebarDeps) {}

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  abstract getChildren(element?: vscode.TreeItem): vscode.TreeItem[];
}

export class StartHereProvider extends BaseTreeProvider {
  getChildren(): vscode.TreeItem[] {
    const units = this.deps.getUnits();
    const cov = computeCoverage(units, (u) => this.deps.getStatus(u));
    const aiLabel = AI_TARGET_LABELS[getConfiguredAiTarget()];

    const items: vscode.TreeItem[] = [
      new SimpleNode(
        `Coverage: ${cov.explained}/${cov.total} (${cov.percent}%)`,
        cov.stale > 0 ? `${cov.stale} stale` : undefined,
        new vscode.ThemeIcon("pie-chart"),
      ),
      new SimpleNode(
        `AI Target: ${aiLabel}`,
        "Change",
        new vscode.ThemeIcon("sparkle"),
        { command: "codeatlas.pickAiTarget", title: "Select AI Target" },
      ),
    ];

    const hubs = rankHubs(this.deps.getGraph(), 12);
    if (hubs.length === 0) {
      items.push(
        new SimpleNode(
          units.length === 0 ? "Open a TS/JS/Python file to index" : "No cross-unit call hubs yet",
          undefined,
          new vscode.ThemeIcon("info"),
        ),
      );
      return items;
    }

    for (const hub of hubs) {
      const info = this.deps.getStatus(hub.unit);
      items.push(
        new UnitNode(
          { unit: hub.unit, status: info.status, summary: info.summary },
          `${hub.callers} in · ${hub.callees} out · ${path.basename(hub.unit.path)}`,
        ),
      );
    }
    return items;
  }
}

export class ExplorerProvider extends BaseTreeProvider {
  private filter: ExplorerFilter = "all";

  getFilter(): ExplorerFilter {
    return this.filter;
  }

  setFilter(filter: ExplorerFilter): void {
    this.filter = filter;
    this.emitter.fire();
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element instanceof FileNode) {
      return element.group.units.map((entry) => new UnitNode(entry));
    }
    const groups = groupUnitsByFile(
      this.deps.getUnits(),
      (u) => this.deps.getStatus(u),
      this.filter,
    );
    if (groups.length === 0) {
      return [
        new SimpleNode(
          this.filter === "all" ? "No indexed files yet" : `No ${this.filter} units`,
          undefined,
          new vscode.ThemeIcon("info"),
        ),
      ];
    }
    return groups.map((g) => new FileNode(g));
  }
}

export class StudyTrailProvider extends BaseTreeProvider {
  getChildren(): vscode.TreeItem[] {
    const trail = this.deps.getTrail();
    if (trail.length === 0) {
      return [new SimpleNode("Inspect a function to start your trail", undefined, new vscode.ThemeIcon("history"))];
    }
    return trail.map((unit) => {
      const info = this.deps.getStatus(unit);
      return new UnitNode(
        { unit, status: info.status, summary: info.summary },
        `${path.basename(unit.path)}:${unit.startLine + 1}`,
      );
    });
  }
}

export class SidebarController {
  readonly startHere: StartHereProvider;
  readonly explorer: ExplorerProvider;
  readonly trail: StudyTrailProvider;

  constructor(deps: SidebarDeps) {
    this.startHere = new StartHereProvider(deps);
    this.explorer = new ExplorerProvider(deps);
    this.trail = new StudyTrailProvider(deps);
  }

  refresh(): void {
    this.startHere.refresh();
    this.explorer.refresh();
    this.trail.refresh();
  }
}
