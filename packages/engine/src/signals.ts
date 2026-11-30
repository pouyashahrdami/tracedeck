import { stripCommentsAndStrings } from "./complexity.js";
import type { Graph } from "./graph.js";
import type { Unit } from "./types.js";

export type SensitiveTag = "database" | "network" | "filesystem" | "payment" | "auth" | "exec";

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
    /\b(db|database|prisma|knex|sequelize|mongoose|cursor|sqlalchemy|psycopg|sqlite3)\s*\.|\b(conn|connection|pool|session|client|engine)\s*\.\s*(query|execute|executemany|exec|raw)\b|\b(INSERT\s+INTO|SELECT\s[\s\S]+?\sFROM|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+(TABLE|VIEW|FUNCTION|PROCEDURE|TRIGGER)|ALTER\s+TABLE|DROP\s+(TABLE|VIEW|FUNCTION)|TRUNCATE)\b/i,
  network:
    /\b(fetch|axios|XMLHttpRequest|urllib|httpx|aiohttp|got|ky|superagent|WebSocket|urlopen)\b|\brequests\.(get|post|put|patch|delete|head|Session)\b|\bhttps?\.(get|request)\b/,
  filesystem: /\b(fs|fsPromises)\s*\.|\b(readFileSync|writeFileSync|readFile|writeFile)\b|\bopen\(|\bshutil\.|\bos\.remove\b/,
  payment: /\b(stripe|paypal|braintree|charge|payment)\b/i,
  auth: /\b(jwt|bcrypt|passport|oauth|password|api_?key|hmac)\b|\b(access|refresh|auth|bearer|csrf)_?token\b/i,
  exec: /\bchild_process\b|\b(execSync|spawnSync|execFile|spawn)\s*\(|\bsubprocess\.|\bos\.system\b|(?<![.\w])eval\s*\(|\bnew Function\s*\(/,
};

const BRANCH = /\b(if|for|while|case|catch|elif|except)\b|&&|\|\||\band\b|\bor\b|\?(?![.?])/g;

// Body regexes dominate the cost and depend only on the unit; CodeLens, review and blast radius all re-ask per unit.
const bodySignals = new WeakMap<Unit, { sensitive: SensitiveTag[]; complexity: number }>();

function fromBody(unit: Unit) {
  let hit = bodySignals.get(unit);
  if (!hit) {
    const isPython = /\.py#/i.test(unit.id);
    const clean = stripCommentsAndStrings(unit.body, isPython);
    const noComments = stripCommentsAndStrings(unit.body, isPython, { keepStrings: true });
    hit = {
      sensitive: (Object.keys(SENSITIVE) as SensitiveTag[]).filter((t) =>
        SENSITIVE[t].test(noComments),
      ),
      complexity: 1 + (clean.match(BRANCH)?.length ?? 0),
    };
    bodySignals.set(unit, hit);
  }
  return hit;
}

export function computeSignals(unit: Unit, graph: Graph): Signals {
  const callers = graph.callersOf(unit.id);
  const { sensitive, complexity } = fromBody(unit);
  return {
    callerCount: callers.length,
    callerFiles: new Set(callers.map((c) => c.path).filter((p) => p !== unit.path)).size,
    calleeCount: graph.calleesOf(unit.id).length,
    exported: unit.exported,
    sensitive,
    lineCount: unit.endLine - unit.startLine + 1,
    complexity,
  };
}
