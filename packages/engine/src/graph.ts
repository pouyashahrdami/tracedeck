import type { Unit } from "./types.js";

/**
 * Name-based call graph. Calls are resolved by simple identifier, so a call
 * to `save` links to every unit named `save`. The VS Code shell can later
 * replace this with language-server-resolved edges behind the same shape.
 */
export interface Graph {
  units: Unit[];
  callersOf(id: string): Unit[];
  calleesOf(id: string): Unit[];
}

export function buildGraph(units: Unit[]): Graph {
  const byName = new Map<string, Unit[]>();
  for (const u of units) {
    if (u.kind === "class") continue;
    byName.set(u.name, [...(byName.get(u.name) ?? []), u]);
  }
  const callees = new Map<string, Unit[]>();
  const callers = new Map<string, Unit[]>();
  for (const u of units) {
    if (u.kind === "class") continue;
    for (const name of u.calls) {
      for (const target of byName.get(name) ?? []) {
        if (target.id === u.id) continue;
        callees.set(u.id, [...(callees.get(u.id) ?? []), target]);
        callers.set(target.id, [...(callers.get(target.id) ?? []), u]);
      }
    }
  }
  return {
    units,
    callersOf: (id) => callers.get(id) ?? [],
    calleesOf: (id) => callees.get(id) ?? [],
  };
}
