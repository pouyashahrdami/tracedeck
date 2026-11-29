import type { Graph } from "./graph.js";
import type { Unit } from "./types.js";

export type SensitiveTag = "database" | "network" | "filesystem" | "payment" | "auth";

export interface Signals {
  callerCount: number;
  /** Distinct files (other than the unit's own) containing callers */
  callerFiles: number;
  calleeCount: number;
  exported: boolean;
  sensitive: SensitiveTag[];
  lineCount: number;
  /** Approximate cyclomatic complexity (keyword/operator count, heuristic) */
  complexity: number;
}

const SENSITIVE: Record<SensitiveTag, RegExp> = {
  database:
    /\b(db|database|prisma|knex|sequelize|mongoose|cursor|sqlalchemy|psycopg|sqlite3)\s*\.|\b(INSERT\s+INTO|SELECT\s[\s\S]+?\sFROM|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(TABLE|VIEW|FUNCTION|PROCEDURE|TRIGGER)|ALTER\s+TABLE|DROP\s+(TABLE|VIEW|FUNCTION)|TRUNCATE)\b/i,
  network: /\b(fetch|axios|XMLHttpRequest|urllib|httpx|aiohttp)\b|\brequests\.(get|post|put|delete)\b|\bhttps?\.request\b/,
  filesystem: /\b(fs|fsPromises)\s*\.|\b(readFileSync|writeFileSync|readFile|writeFile)\b|\bopen\(|\bshutil\.|\bos\.remove\b/,
  payment: /\b(stripe|paypal|braintree|charge|payment)\b/i,
  auth: /\b(jwt|bcrypt|passport|oauth|password)\b/i,
};

const BRANCH = /\b(if|for|while|case|catch|elif|except)\b|&&|\|\||\band\b|\bor\b|\?(?![.?])/g;

export function computeSignals(unit: Unit, graph: Graph): Signals {
  const callers = graph.callersOf(unit.id);
  const sensitive = (Object.keys(SENSITIVE) as SensitiveTag[]).filter((t) => SENSITIVE[t].test(unit.body));
  return {
    callerCount: callers.length,
    callerFiles: new Set(callers.map((c) => c.path).filter((p) => p !== unit.path)).size,
    calleeCount: graph.calleesOf(unit.id).length,
    exported: unit.exported,
    sensitive,
    lineCount: unit.endLine - unit.startLine + 1,
    complexity: 1 + (unit.body.match(BRANCH)?.length ?? 0),
  };
}
