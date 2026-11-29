import * as path from "node:path";
import * as vscode from "vscode";
import type { Unit } from "../../engine/src/index.js";
import {
  buildFolderTree,
  groupUnitsByFile,
  type ExplorerFilter,
  type FileGroup,
  type FolderTreeItem,
  type TreeEntry,
  type UnitEntry,
  type UnitStatus,
  type UnitStatusInfo,
} from "./sidebarCore.js";

export type { ExplorerFilter, FileGroup, UnitEntry, UnitStatus, UnitStatusInfo };

export interface SidebarDeps {
  getUnits(): Unit[];
  getStatus(unit: Unit): UnitStatusInfo;
  getFolderStatus?(folderPath: string): { role: string; stale: boolean } | undefined;
}

function statusIcon(status: UnitStatus): vscode.ThemeIcon {
  if (status === "explained") return new vscode.ThemeIcon("pass-filled", new vscode.ThemeColor("testing.iconPassed"));
  if (status === "stale") return new vscode.ThemeIcon("warning", new vscode.ThemeColor("editorWarning.foreground"));
  return new vscode.ThemeIcon("circle-outline");
}

function inspectCommand(unitId: string): vscode.Command {
  return { command: "tracedeck.inspect", title: "Inspect", arguments: [unitId] };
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

  constructor(entry: UnitEntry) {
    super(entry.unit.name, vscode.TreeItemCollapsibleState.None);
    this.unit = entry.unit;
    this.description = entry.summary ?? "Unexplained";
    this.tooltip = `${entry.unit.qualifiedName} (${entry.unit.path}:${entry.unit.startLine + 1})\n${entry.summary ?? "Click to inspect or ask AI"}`;
    this.iconPath = statusIcon(entry.status);
    this.command = inspectCommand(entry.unit.id);
    this.contextValue = "unit";
  }
}

function toTreeNode(entry: TreeEntry, getFolderStatus?: SidebarDeps["getFolderStatus"]): vscode.TreeItem {
  return entry.kind === "folder" ? new FolderNode(entry, getFolderStatus?.(entry.path)) : new FileNode(entry.group);
}

export class ExplorerProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private filter: ExplorerFilter = "all";
  private view: vscode.TreeView<vscode.TreeItem> | undefined;

  constructor(private readonly deps: SidebarDeps) {}

  attachView(view: vscode.TreeView<vscode.TreeItem>): void {
    this.view = view;
    this.syncViewDescription();
  }

  refresh(): void {
    this.emitter.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getFilter(): ExplorerFilter {
    return this.filter;
  }

  setFilter(filter: ExplorerFilter): void {
    this.filter = filter;
    this.syncViewDescription();
    this.emitter.fire();
  }

  private syncViewDescription(): void {
    if (!this.view) return;
    this.view.description = this.filter === "all" ? undefined : `Filter: ${this.filter}`;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element instanceof FolderNode) {
      return element.folder.children.map((c) => toTreeNode(c, this.deps.getFolderStatus));
    }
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
          new vscode.ThemeIcon("info"),
        ),
      ];
    }
    return buildFolderTree(groups).map((c) => toTreeNode(c, this.deps.getFolderStatus));
  }
}
