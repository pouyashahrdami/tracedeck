import {
  complexityRank,
  computeSignals,
  estimateComplexity,
  scoreCriticality,
  type Card,
  type ComplexityReport,
  type Graph,
  type Unit,
} from "../../engine/src/index.js";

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

export interface SearchHit {
  unit: Unit;
  status: UnitStatus;
  summary?: string;
  critLevel: "HIGH" | "MEDIUM" | "LOW";
  critScore: number;
  callers: number;
  callees: number;
  effects: string[];
}

const EFFECT_ALIAS: Record<string, string> = { db: "database", net: "network", fs: "filesystem", pay: "payment", sh: "exec" };

export function searchUnits(
  units: readonly Unit[],
  query: string,
  getStatus: (u: Unit) => UnitStatusInfo,
  graph: Graph,
  getEffects?: (u: Unit) => string[],
  limit = 30,
): SearchHit[] {
  // `effect:db` and `path:src/` narrow the results; everything else is a free-text term.
  const effectFilters: string[] = [];
  const pathFilters: string[] = [];
  const tokens: string[] = [];
  for (const t of query.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    const m = /^(effect|path):(.+)$/.exec(t);
    if (m?.[1] === "effect") effectFilters.push(EFFECT_ALIAS[m[2]!] ?? m[2]!);
    else if (m) pathFilters.push(m[2]!);
    else tokens.push(t);
  }
  if (tokens.length === 0 && effectFilters.length === 0 && pathFilters.length === 0) return [];
  const q = tokens.join(" ");
  // Text rank first; risk (a regex pass over each body) only for the best candidates, so a one-letter query stays instant on 100k functions.
  const matched: { unit: Unit; info: UnitStatusInfo; effects: string[]; rank: number }[] = [];

  for (const unit of units) {
    if (unit.kind === "class") continue;
    const info = getStatus(unit);
    const effects = getEffects ? getEffects(unit) : [];
    const nameLow = unit.name.toLowerCase();
    const qualLow = unit.qualifiedName.toLowerCase();
    const pathLow = unit.path.toLowerCase();
    const sumLow = (info.summary ?? "").toLowerCase();
    const effLow = effects.join(" ").toLowerCase();

    const hay = `${nameLow} ${qualLow} ${pathLow} ${sumLow} ${effLow}`;
    if (!tokens.every((t) => hay.includes(t))) continue;
    if (!effectFilters.every((f) => effLow.includes(f))) continue;
    if (!pathFilters.every((f) => pathLow.includes(f))) continue;

    let rank = 0;
    if (q) {
      if (nameLow === q) rank += 120;
      else if (nameLow.startsWith(q)) rank += 80;
      else if (nameLow.includes(q)) rank += 50;
      if (qualLow.includes(q)) rank += 30;
      if (pathLow.includes(q)) rank += 20;
      if (effLow.includes(q)) rank += 15;
      if (sumLow.includes(q)) rank += 10;
    }
    matched.push({ unit, info, effects, rank });
  }

  const byName = (a: { unit: Unit }, b: { unit: Unit }) => a.unit.name.localeCompare(b.unit.name);
  return matched
    .sort((a, b) => b.rank - a.rank || byName(a, b))
    .slice(0, Math.max(limit * 5, 150))
    .map(({ unit, info, effects, rank }) => {
      const { level, score } = scoreCriticality(computeSignals(unit, graph));
      const hit: SearchHit = {
        unit,
        status: info.status,
        summary: info.summary,
        critLevel: level,
        critScore: score,
        callers: graph.callersOf(unit.id).length,
        callees: graph.calleesOf(unit.id).length,
        effects,
      };
      return { hit, rank: rank + Math.round(score * 0.25) };
    })
    .sort((a, b) => b.rank - a.rank || byName(a.hit, b.hit))
    .slice(0, limit)
    .map((x) => x.hit);
}

export interface EffectBucket {
  effect: string;
  units: { unit: Unit; status: UnitStatus; summary?: string; critLevel: "HIGH" | "MEDIUM" | "LOW"; critScore: number }[];
}

export function groupByEffect(
  units: readonly Unit[],
  graph: Graph,
  getStatus: (u: Unit) => UnitStatusInfo,
  getCard?: (u: Unit) => Card | undefined,
): EffectBucket[] {
  const buckets = new Map<string, EffectBucket["units"]>();

  for (const unit of units) {
    if (unit.kind === "class") continue;
    const card = getCard?.(unit);
    const sig = computeSignals(unit, graph);
    const cats = new Set<string>();
    if (card?.effects?.length) {
      for (const e of card.effects) {
        const norm = e.trim().toLowerCase();
        if (norm) cats.add(norm);
      }
    }
    for (const tag of sig.sensitive) cats.add(tag);
    if (cats.size === 0) continue;

    const info = getStatus(unit);
    const { level, score } = scoreCriticality(sig);
    const entry = { unit, status: info.status, summary: info.summary, critLevel: level, critScore: score };
    for (const cat of cats) {
      const list = buckets.get(cat) ?? [];
      list.push(entry);
      buckets.set(cat, list);
    }
  }

  return [...buckets.entries()]
    .map(([effect, list]) => ({
      effect,
      units: list.sort((a, b) => b.critScore - a.critScore || a.unit.name.localeCompare(b.unit.name)),
    }))
    .sort((a, b) => b.units.length - a.units.length || a.effect.localeCompare(b.effect));
}

export type Lens = "files" | "hotspots" | "entries" | "unused" | "effects" | "attention" | "complexity" | "recent";
export const LENS_LABELS: Record<Lens, string> = {
  files: "Files",
  hotspots: "Hotspots",
  entries: "Entry points",
  unused: "Unused (candidates)",
  effects: "Effects",
  attention: "Needs attention",
  complexity: "Complexity & perf",
  recent: "Recent",
};

export interface ComplexityEntry {
  unit: Unit;
  report: ComplexityReport;
}

/** Rank non-class functions with non-trivial time/space complexity or perf flags. */
export function rankByComplexity(units: readonly Unit[], limit = 50): ComplexityEntry[] {
  const ranked: { unit: Unit; report: ComplexityReport; score: number }[] = [];
  for (const unit of units) {
    if (unit.kind === "class") continue;
    const report = estimateComplexity(unit);
    const rank = complexityRank(report.estimatedTime);
    if (rank < 2 && report.perfFlags.length === 0) continue;
    const score = rank * 10 + report.perfFlags.length * 4 + (report.estimatedSpace === "O(n^2+)" ? 5 : 0);
    ranked.push({ unit, report, score });
  }
  return ranked
    .sort((a, b) => b.score - a.score || a.unit.name.localeCompare(b.unit.name))
    .slice(0, limit)
    .map(({ unit, report }) => ({ unit, report }));
}

/** What deserves a look first: explanations gone stale, and high-risk code nobody has explained. */
export function attentionGroups(
  units: readonly Unit[],
  getStatus: (u: Unit) => UnitStatusInfo,
  levelOf: (u: Unit) => "HIGH" | "MEDIUM" | "LOW",
): { stale: Unit[]; risky: Unit[] } {
  const stale: Unit[] = [];
  const risky: Unit[] = [];
  for (const u of units) {
    const { status } = getStatus(u);
    if (status === "stale") stale.push(u);
    else if (status === "unexplained" && levelOf(u) === "HIGH") risky.push(u);
  }
  return { stale, risky };
}
