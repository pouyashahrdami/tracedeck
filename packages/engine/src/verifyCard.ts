import type { Card, Relation } from "./card.js";
import type { Graph } from "./graph.js";
import type { Unit } from "./types.js";

export interface CardProblem {
  relation: Relation;
  problem: "not-a-callee" | "not-a-caller";
}

/** Relations in a card that the call graph does not back up (the AI said "calls X" but X is not a callee). */
export function verifyCard(card: Card, unit: Unit, graph: Graph): CardProblem[] {
  const callees = new Set(graph.calleesOf(unit.id).map((u) => u.id));
  const callers = new Set(graph.callersOf(unit.id).map((u) => u.id));
  const problems: CardProblem[] = [];
  for (const relation of card.relations) {
    if (relation.role === "calls" && !callees.has(relation.unit)) problems.push({ relation, problem: "not-a-callee" });
    if (relation.role === "calledBy" && !callers.has(relation.unit)) problems.push({ relation, problem: "not-a-caller" });
  }
  return problems;
}
