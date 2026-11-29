import type { Graph } from "./graph.js";
import type { Unit } from "./types.js";

export interface PackOptions {
  /** Approximate budget; ~4 chars per token */
  maxChars: number;
  /** Known one-line summaries by unit id; used instead of raw callee code */
  summaries?: Map<string, string>;
}

export interface ContextPack {
  text: string;
  /** Unit ids actually included, the only ids the model may reference */
  callees: string[];
  callers: string[];
  truncated: boolean;
}

const MAX_CALLER_LINES = 6;

function calleeBlock(u: Unit, summaries?: Map<string, string>): string {
  const s = summaries?.get(u.id);
  return s ? `- ${u.id}: ${s}` : `- ${u.id}:\n${u.body}`;
}

function callerBlock(u: Unit): string {
  const lines = u.body.split("\n");
  const snippet = lines.slice(0, MAX_CALLER_LINES).join("\n") + (lines.length > MAX_CALLER_LINES ? "\n..." : "");
  return `- ${u.id}:\n${snippet}`;
}

const uniq = (us: Unit[]) => [...new Map(us.map((u) => [u.id, u])).values()];

export function packContext(unit: Unit, graph: Graph, opts: PackOptions): ContextPack {
  const callees = uniq(graph.calleesOf(unit.id));
  const callers = uniq(graph.callersOf(unit.id));
  const head = `## Unit ${unit.id} (${unit.kind})\n${unit.body}`;

  const build = (calleeList: Unit[], callerList: Unit[]) => {
    const parts = [head];
    if (calleeList.length) parts.push(`## Callees\n${calleeList.map((u) => calleeBlock(u, opts.summaries)).join("\n")}`);
    if (callerList.length) parts.push(`## Callers\n${callerList.map(callerBlock).join("\n")}`);
    return parts.join("\n\n");
  };

  let keptCallees = callees;
  let keptCallers = callers;
  let text = build(keptCallees, keptCallers);
  // Drop least relevant first: callers (last to first), then callees.
  while (text.length > opts.maxChars && keptCallers.length) {
    keptCallers = keptCallers.slice(0, -1);
    text = build(keptCallees, keptCallers);
  }
  while (text.length > opts.maxChars && keptCallees.length) {
    keptCallees = keptCallees.slice(0, -1);
    text = build(keptCallees, keptCallers);
  }
  let hardCut = false;
  if (text.length > opts.maxChars) {
    text = text.slice(0, opts.maxChars);
    hardCut = true;
  }

  return {
    text,
    callees: keptCallees.map((u) => u.id),
    callers: keptCallers.map((u) => u.id),
    truncated: hardCut || keptCallees.length < callees.length || keptCallers.length < callers.length,
  };
}
