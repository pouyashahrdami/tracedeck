import type { Unit } from "../../engine/src/index.js";

export type UnitStatus = "explained" | "stale" | "unexplained";
export type ExplorerFilter = "all" | UnitStatus;

export interface UnitStatusInfo {
  status: UnitStatus;
  summary?: string;
}

export interface UnitEntry {
  unit: Unit;
  status: UnitStatus;
  summary?: string;
}

export interface FileGroup {
  path: string;
  units: UnitEntry[];
  explained: number;
  stale: number;
  total: number;
}

export interface CoverageSummary {
  explained: number;
  stale: number;
  unexplained: number;
  total: number;
  percent: number;
}

export function computeCoverage(
  units: readonly Unit[],
  getStatus: (u: Unit) => UnitStatusInfo,
): CoverageSummary {
  let explained = 0;
  let stale = 0;
  let unexplained = 0;
  for (const u of units) {
    const { status } = getStatus(u);
    if (status === "explained") explained++;
    else if (status === "stale") stale++;
    else unexplained++;
  }
  const total = units.length;
  const percent = total === 0 ? 0 : Math.round((explained / total) * 100);
  return { explained, stale, unexplained, total, percent };
}

export function groupUnitsByFile(
  units: readonly Unit[],
  getStatus: (u: Unit) => UnitStatusInfo,
  filter: ExplorerFilter,
): FileGroup[] {
  const byFile = new Map<string, { all: UnitEntry[]; explained: number; stale: number }>();

  for (const unit of units) {
    const info = getStatus(unit);
    const bucket = byFile.get(unit.path) ?? { all: [], explained: 0, stale: 0 };
    bucket.all.push({ unit, status: info.status, summary: info.summary });
    if (info.status === "explained") bucket.explained++;
    else if (info.status === "stale") bucket.stale++;
    byFile.set(unit.path, bucket);
  }

  const groups: FileGroup[] = [];
  for (const [path, bucket] of [...byFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    bucket.all.sort((a, b) => a.unit.startLine - b.unit.startLine);
    const filtered = filter === "all" ? bucket.all : bucket.all.filter((e) => e.status === filter);
    if (filtered.length === 0) continue;
    groups.push({
      path,
      units: filtered,
      explained: bucket.explained,
      stale: bucket.stale,
      total: bucket.all.length,
    });
  }
  return groups;
}

export interface FolderTreeItem {
  kind: "folder";
  name: string;
  path: string;
  children: TreeEntry[];
  explained: number;
  stale: number;
  total: number;
}

export interface FileTreeItem {
  kind: "file";
  group: FileGroup;
}

export type TreeEntry = FolderTreeItem | FileTreeItem;

interface MutableDir {
  name: string;
  path: string;
  dirs: Map<string, MutableDir>;
  files: FileGroup[];
}

function finalizeDir(dir: MutableDir): TreeEntry[] {
  const folders: FolderTreeItem[] = [];
  for (const child of dir.dirs.values()) {
    let cur = child;
    let name = cur.name;
    while (cur.dirs.size === 1 && cur.files.length === 0) {
      const only = [...cur.dirs.values()][0]!;
      name = `${name}/${only.name}`;
      cur = only;
    }
    const children = finalizeDir(cur);
    let explained = 0;
    let stale = 0;
    let total = 0;
    for (const entry of children) {
      if (entry.kind === "folder") {
        explained += entry.explained;
        stale += entry.stale;
        total += entry.total;
      } else {
        explained += entry.group.explained;
        stale += entry.group.stale;
        total += entry.group.total;
      }
    }
    folders.push({ kind: "folder", name, path: cur.path, children, explained, stale, total });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name));
  const files: FileTreeItem[] = [...dir.files]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((group) => ({ kind: "file", group }));
  return [...folders, ...files];
}

export function buildFolderTree(groups: readonly FileGroup[]): TreeEntry[] {
  const root: MutableDir = { name: "", path: "", dirs: new Map(), files: [] };
  for (const group of groups) {
    const parts = group.path.split(/[\\/]/).filter(Boolean);
    const fileName = parts.pop();
    if (!fileName) continue;
    let cur = root;
    for (const seg of parts) {
      const nextPath = cur.path ? `${cur.path}/${seg}` : seg;
      let next = cur.dirs.get(seg);
      if (!next) {
        next = { name: seg, path: nextPath, dirs: new Map(), files: [] };
        cur.dirs.set(seg, next);
      }
      cur = next;
    }
    cur.files.push(group);
  }
  return finalizeDir(root);
}

export function findUnitAtCursor(
  units: readonly Unit[],
  relPath: string,
  line: number,
): Unit | undefined {
  return units
    .filter((u) => u.path === relPath && u.kind !== "class" && u.startLine <= line && line <= u.endLine)
    .sort((a, b) => b.startLine - a.startLine || (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];
}
