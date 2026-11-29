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
