import type { Unit } from "./types.js";

/**
 * Name-based call graph. Calls are resolved by simple identifier, so a call
 * to `save` links to every unit named `save`. The VS Code shell can later
 * replace this with language-server-resolved edges behind the same shape.
 */
export interface Graph {
  units: Unit[];
  unit?(id: string): Unit | undefined;
  callersOf(id: string): Unit[];
  calleesOf(id: string): Unit[];
}

export function getGraphUnit(graph: Graph, id: string): Unit | undefined {
  return graph.unit ? graph.unit(id) : graph.units.find((u) => u.id === id);
}

// Spreading into a new array per edge is O(n^2) for hot names like `get`.
function push(m: Map<string, Unit[]>, key: string, v: Unit) {
  const list = m.get(key);
  if (list) list.push(v);
  else m.set(key, [v]);
}

export function buildGraph(units: Unit[]): Graph {
  const byId = new Map<string, Unit>();
  const byName = new Map<string, Unit[]>();
  for (const u of units) {
    byId.set(u.id, u);
    if (u.kind === "class") continue;
    const list = byName.get(u.name);
    if (list) list.push(u);
    else byName.set(u.name, [u]);
  }
  const callees = new Map<string, Unit[]>();
  const callers = new Map<string, Unit[]>();
  for (const u of units) {
    if (u.kind === "class") continue;
    for (const name of u.calls) {
      for (const target of byName.get(name) ?? []) {
        if (target.id === u.id) continue;
        push(callees, u.id, target);
        push(callers, target.id, u);
      }
    }
  }
  return {
    units,
    unit: (id) => byId.get(id),
    callersOf: (id) => callers.get(id) ?? [],
    calleesOf: (id) => callees.get(id) ?? [],
  };
}

export interface SubgraphEdge {
  from: string;
  to: string;
}

export interface SubgraphNode {
  unit: Unit;
  hop: 1 | 2;
}

export interface Subgraph {
  center: Unit;
  callers: SubgraphNode[];
  callees: SubgraphNode[];
  edges: SubgraphEdge[];
}

export function buildSubgraph(unitId: string, graph: Graph, depth: 1 | 2 = 1): Subgraph | undefined {
  const center = getGraphUnit(graph, unitId);
  if (!center) return undefined;

  const edges: SubgraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const addEdge = (from: string, to: string) => {
    const key = `${from}->${to}`;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      edges.push({ from, to });
    }
  };

  const collect = (dir: "callers" | "callees"): SubgraphNode[] => {
    const seen = new Set<string>([unitId]);
    const result: SubgraphNode[] = [];
    const step = (id: string) => (dir === "callers" ? graph.callersOf(id) : graph.calleesOf(id));

    const expand = (parents: Unit[], hop: 1 | 2): Unit[] => {
      const added: Unit[] = [];
      for (const parent of parents) {
        for (const u of step(parent.id)) {
          addEdge(dir === "callers" ? u.id : parent.id, dir === "callers" ? parent.id : u.id);
          if (!seen.has(u.id)) {
            seen.add(u.id);
            result.push({ unit: u, hop });
            added.push(u);
          }
        }
      }
      return added;
    };

    const hop1 = expand([center], 1);
    if (depth === 2) expand(hop1, 2);
    return result;
  };

  return {
    center,
    callers: collect("callers"),
    callees: collect("callees"),
    edges,
  };
}

export interface FileSubgraphNode {
  file: string;
  hop: 1 | 2;
  unitCount: number;
}

export interface FileSubgraphEdge {
  from: string;
  to: string;
  weight: number;
}

export interface FileSubgraph {
  center: string;
  unitCount: number;
  fedFrom: FileSubgraphNode[];
  feedsInto: FileSubgraphNode[];
  edges: FileSubgraphEdge[];
}

export function buildFileGraph(filePath: string, graph: Graph, depth: 1 | 2 = 1): FileSubgraph | undefined {
  const unitCounts = new Map<string, number>();
  for (const u of graph.units) {
    unitCounts.set(u.path, (unitCounts.get(u.path) ?? 0) + 1);
  }
  const centerCount = unitCounts.get(filePath);
  if (!centerCount) return undefined;

  const outWeights = new Map<string, Map<string, number>>();
  const inWeights = new Map<string, Map<string, number>>();
  for (const u of graph.units) {
    for (const callee of graph.calleesOf(u.id)) {
      if (callee.path === u.path) continue;
      const outMap = outWeights.get(u.path) ?? new Map<string, number>();
      outMap.set(callee.path, (outMap.get(callee.path) ?? 0) + 1);
      outWeights.set(u.path, outMap);

      const inMap = inWeights.get(callee.path) ?? new Map<string, number>();
      inMap.set(u.path, (inMap.get(u.path) ?? 0) + 1);
      inWeights.set(callee.path, inMap);
    }
  }

  const edges: FileSubgraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const addEdge = (from: string, to: string, weight: number) => {
    const key = `${from}->${to}`;
    if (!edgeKeys.has(key)) {
      edgeKeys.add(key);
      edges.push({ from, to, weight });
    }
  };

  const collect = (dir: "fedFrom" | "feedsInto"): FileSubgraphNode[] => {
    const seen = new Set<string>([filePath]);
    const result: FileSubgraphNode[] = [];
    const neighborsOf = (f: string) => (dir === "fedFrom" ? inWeights.get(f) : outWeights.get(f));

    const expand = (parents: string[], hop: 1 | 2): string[] => {
      const added: string[] = [];
      for (const parent of parents) {
        const neighbors = neighborsOf(parent);
        if (!neighbors) continue;
        for (const [neighbor, weight] of neighbors) {
          addEdge(dir === "fedFrom" ? neighbor : parent, dir === "fedFrom" ? parent : neighbor, weight);
          if (!seen.has(neighbor)) {
            seen.add(neighbor);
            result.push({ file: neighbor, hop, unitCount: unitCounts.get(neighbor) ?? 0 });
            added.push(neighbor);
          }
        }
      }
      return added;
    };

    const hop1 = expand([filePath], 1);
    if (depth === 2) expand(hop1, 2);
    return result;
  };

  return {
    center: filePath,
    unitCount: centerCount,
    fedFrom: collect("fedFrom"),
    feedsInto: collect("feedsInto"),
    edges,
  };
}

export interface HubEntry {
  unit: Unit;
  callers: number;
  callees: number;
  score: number;
}

export function rankHubs(graph: Graph, limit = 10): HubEntry[] {
  const entries: HubEntry[] = [];
  for (const unit of graph.units) {
    if (unit.kind === "class") continue;
    const callers = graph.callersOf(unit.id).length;
    const callees = graph.calleesOf(unit.id).length;
    const score = callers + callees;
    if (score > 0) {
      entries.push({ unit, callers, callees, score });
    }
  }
  entries.sort(
    (a, b) =>
      b.score - a.score ||
      b.callers - a.callers ||
      a.unit.path.localeCompare(b.unit.path) ||
      a.unit.startLine - b.unit.startLine,
  );
  return entries.slice(0, limit);
}

/** Resolves what a person typed to units: an exact id, else every function whose qualified or plain name matches (so `save` surfaces `A.save` too). */
export function findUnits(graph: Graph, query: string): Unit[] {
  const byId = getGraphUnit(graph, query);
  if (byId) return [byId];
  const fns = graph.units.filter((u) => u.kind !== "class");
  return fns.filter((u) => u.qualifiedName === query || u.name === query);
}
