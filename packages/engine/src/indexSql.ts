import { hashBody } from "./indexFile.js";
import type { Unit } from "./types.js";

const SQL_BUILTIN_CALLS = new Set([
  "count", "sum", "avg", "min", "max", "coalesce", "nullif", "cast", "convert",
  "now", "current_timestamp", "current_date", "date_trunc", "extract",
  "lower", "upper", "trim", "length", "substring", "substr", "concat", "replace",
  "row_number", "rank", "dense_rank", "lag", "lead", "over", "partition",
  "exists", "not", "in", "any", "all", "values", "if", "case", "when",
  "json_build_object", "jsonb_build_object", "array_agg", "string_agg", "unnest",
]);

interface RawStatement {
  text: string;
  startLine: number;
  endLine: number;
  leadingName?: string;
}

/** Build an O(log L) line-offset table so lineOf(idx) avoids quadratic string slicing. */
function buildLineLookup(source: string): (idx: number) => number {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return (idx: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid]! <= idx) lo = mid + 1;
      else hi = mid - 1;
    }
    return hi;
  };
}

/** Split SQL source into top-level statements, respecting comments, quotes, and $$ blocks. */
function splitSqlStatements(source: string): RawStatement[] {
  const statements: RawStatement[] = [];
  const lineOf = buildLineLookup(source);

  let i = 0;
  let stmtStart = 0;
  let leadingName: string | undefined;
  const n = source.length;

  const flush = (endIdx: number) => {
    const raw = source.slice(stmtStart, endIdx);
    const trimmed = raw.trim();
    if (trimmed) {
      const leadOffset = raw.search(/\S/);
      const startLine = lineOf(stmtStart + Math.max(0, leadOffset));
      const endLine = lineOf(Math.max(stmtStart, endIdx - 1));
      statements.push({ text: trimmed, startLine, endLine, leadingName });
    }
    leadingName = undefined;
    stmtStart = endIdx + 1;
  };

  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];

    // Line comment: -- ...
    if (ch === "-" && next === "-") {
      const nl = source.indexOf("\n", i);
      const comment = (nl === -1 ? source.slice(i) : source.slice(i, nl)).trim();
      const nameMatch = comment.match(/^--\s*(?:@?name\s*[:\s])\s*([A-Za-z_][\w$.-]*)/i);
      if (nameMatch && source.slice(stmtStart, i).trim() === "") {
        leadingName = nameMatch[1];
      }
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }

    // Block comment: /* ... */
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }

    // Single-quoted string '...'
    if (ch === "'") {
      i++;
      while (i < n) {
        if (source[i] === "'" && source[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (source[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Dollar-quoted block $$ ... $$ or $tag$ ... $tag$
    if (ch === "$") {
      const tagMatch = source.slice(i).match(/^\$[A-Za-z_0-9]*\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        const end = source.indexOf(tag, i + tag.length);
        if (end === -1) break;
        i = end + tag.length;
        continue;
      }
    }

    if (ch === ";") {
      flush(i);
    }
    i++;
  }

  if (stmtStart < n) flush(n);
  return statements;
}

function stripSchemaAndQuotes(ident: string): string {
  const parts = ident.split(".").map((p) => p.replace(/^["`\[]|["`\]]$/g, ""));
  return parts[parts.length - 1] ?? ident;
}

function stripSqlCommentsAndStrings(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:''|[^'])*'/g, "''");
}

function collectSqlCalls(sql: string, ownName?: string): string[] {
  const cleaned = stripSqlCommentsAndStrings(sql);
  const refs = new Set<string>();
  const addRef = (raw: string | undefined) => {
    if (!raw) return;
    const name = stripSchemaAndQuotes(raw);
    if (!name || name === ownName) return;
    if (SQL_BUILTIN_CALLS.has(name.toLowerCase())) return;
    refs.add(name);
  };

  // Table/view references: FROM x, JOIN x, INTO x, UPDATE x, REFERENCES x, TRUNCATE x
  const tablePattern =
    /\b(?:FROM|JOIN|INTO|UPDATE|REFERENCES|TRUNCATE(?:\s+TABLE)?)\s+(?!ONLY\b|LATERAL\b|SELECT\b|\()([A-Za-z_"`\[][\w$."`\]]*)/gi;
  for (const m of cleaned.matchAll(tablePattern)) {
    addRef(m[1]);
  }
  const triggerTarget = cleaned.match(/\bCREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\b[\s\S]*?\bON\s+([A-Za-z_"`\[][\w$."`\]]*)/i);
  if (triggerTarget) addRef(triggerTarget[1]);

  // Function/procedure calls: CALL proc(...) or fn_name(...)
  const callPattern = /\b([A-Za-z_][\w$.]*)\s*\(/g;
  for (const m of cleaned.matchAll(callPattern)) {
    const candidate = m[1]!;
    if (
      /^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH|AS|ON|IN|AND|OR|NOT|WHERE|HAVING|GROUP|ORDER|TABLE|RETURNS|USING|CHECK|PRIMARY|FOREIGN|UNIQUE|REFERENCES|KEY|INDEX|CONSTRAINT|DEFAULT|INTERVAL|ARRAY|ROW|STRUCT|RECORD)$/i.test(
        candidate,
      )
    ) {
      continue;
    }
    addRef(candidate);
  }

  return [...refs];
}

function extractBalancedParens(text: string, openIdx: number): { content: string; endIdx: number } | undefined {
  if (text[openIdx] !== "(") return undefined;
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "-" && text[i + 1] === "-") {
      const nl = text.indexOf("\n", i);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === "'") {
      i++;
      while (i < text.length) {
        if (text[i] === "'" && text[i + 1] === "'") { i += 2; continue; }
        if (text[i] === "'") break;
        i++;
      }
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) {
        return { content: text.slice(openIdx + 1, i), endIdx: i };
      }
    }
  }
  return undefined;
}

function extractCtes(stmt: RawStatement, parentName: string, filePath: string): Unit[] {
  const cleaned = stripSqlCommentsAndStrings(stmt.text);
  const withMatch = cleaned.match(/^\s*WITH\s+(?:RECURSIVE\s+)?/i);
  if (!withMatch) return [];

  const units: Unit[] = [];
  let pos = withMatch[0].length;
  const text = stmt.text;

  // Walk CTEs on original text using a regex starting after WITH
  const origWith = text.match(/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*WITH\s+(?:RECURSIVE\s+)?/i);
  if (!origWith) return [];
  pos = origWith[0].length;

  const lineOfText = buildLineLookup(text);
  while (pos < text.length) {
    const rest = text.slice(pos);
    const cteHead = rest.match(/^\s*([A-Za-z_"`\[][\w"`\]]*)\s+AS\s*\(/i);
    if (!cteHead) break;
    const cteName = stripSchemaAndQuotes(cteHead[1]!);
    const openIdx = pos + cteHead[0].length - 1;
    const parens = extractBalancedParens(text, openIdx);
    if (!parens) break;

    const cteStart = pos + rest.search(/\S/);
    const cteBody = text.slice(cteStart, parens.endIdx + 1);
    const offsetLines = lineOfText(cteStart);
    const bodyLines = cteBody.split("\n").length - 1;
    const qualifiedName = `${parentName}.${cteName}`;
    units.push({
      id: `${filePath}#${qualifiedName}`,
      name: cteName,
      qualifiedName,
      kind: "method",
      path: filePath,
      startLine: stmt.startLine + offsetLines,
      endLine: stmt.startLine + offsetLines + bodyLines,
      bodyHash: hashBody(cteBody),
      exported: false,
      calls: collectSqlCalls(cteBody, cteName),
      body: cteBody,
    });

    pos = parens.endIdx + 1;
    const after = text.slice(pos).match(/^\s*,/);
    if (!after) break;
    pos += after[0].length;
  }

  return units;
}

function splitTopLevelCommas(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      const item = raw.slice(start, i).replace(/\s+/g, " ").trim();
      if (item) out.push(item);
      start = i + 1;
    }
  }
  const tail = raw.slice(start).replace(/\s+/g, " ").trim();
  if (tail) out.push(tail);
  return out;
}

function classifyStatement(
  stmt: RawStatement,
  usedNames: Map<string, number>,
): { name: string; exported: boolean; params?: string[]; returnType?: string } {
  const cleaned = stripSqlCommentsAndStrings(stmt.text).trim();

  // CREATE [OR REPLACE] [TEMP|TEMPORARY] FUNCTION|PROCEDURE name(params) [RETURNS type]
  const routineHead = cleaned.match(
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:FUNCTION|PROCEDURE)\s+([A-Za-z_"`\[][\w$."`\]]*)\s*\(/i,
  );
  if (routineHead) {
    const parenIdx = routineHead[0].length - 1;
    const parens = extractBalancedParens(cleaned, parenIdx);
    if (parens) {
      const name = stripSchemaAndQuotes(routineHead[1]!);
      const rawParams = parens.content.trim();
      const params = rawParams ? splitTopLevelCommas(rawParams) : [];
      const after = cleaned.slice(parens.endIdx + 1);
      const retMatch = after.match(/^\s*RETURNS\s+([^\s;]+(?:\s+(?!AS\b|LANGUAGE\b)[^\s(;]+)?)/i);
      const returnType = retMatch?.[1]?.trim();
      return { name, exported: true, params, ...(returnType ? { returnType } : {}) };
    }
  }

  // CREATE [OR REPLACE] [MATERIALIZED] VIEW name
  const viewMatch = cleaned.match(
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_"`\[][\w$."`\]]*)/i,
  );
  if (viewMatch) {
    return { name: stripSchemaAndQuotes(viewMatch[1]!), exported: true };
  }

  // CREATE [TEMP|UNLOGGED] TABLE name
  const tableMatch = cleaned.match(
    /^CREATE\s+(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_"`\[][\w$."`\]]*)/i,
  );
  if (tableMatch) {
    return { name: stripSchemaAndQuotes(tableMatch[1]!), exported: true };
  }

  // CREATE [OR REPLACE] TRIGGER name
  const triggerMatch = cleaned.match(
    /^CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+([A-Za-z_"`\[][\w$."`\]]*)/i,
  );
  if (triggerMatch) {
    return { name: stripSchemaAndQuotes(triggerMatch[1]!), exported: true };
  }

  if (stmt.leadingName) {
    return { name: stmt.leadingName, exported: true };
  }

  // Fallback for DML / ALTER / DROP / WITH ... SELECT
  const dmlMatch = cleaned.match(
    /^(?:WITH\b[\s\S]*?\)\s*)?(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+\w+)\s+([A-Za-z_"`\[][\w$."`\]]*)?/i,
  );
  let base = "query";
  if (dmlMatch) {
    const verb = dmlMatch[1]!.toLowerCase().split(/\s+/)[0]!;
    const target = dmlMatch[2] && !/^(FROM|WHERE|SET|VALUES|\*)$/i.test(dmlMatch[2])
      ? `_${stripSchemaAndQuotes(dmlMatch[2])}`
      : "";
    base = `${verb}${target}`;
  }
  const count = (usedNames.get(base) ?? 0) + 1;
  usedNames.set(base, count);
  return { name: count === 1 ? base : `${base}_${count}`, exported: false };
}

export function indexSql(filePath: string, source: string): Unit[] {
  const statements = splitSqlStatements(source);
  const units: Unit[] = [];
  const usedNames = new Map<string, number>();

  for (const stmt of statements) {
    const info = classifyStatement(stmt, usedNames);
    const ctes = extractCtes(stmt, info.name, filePath);
    const cteNames = new Set(ctes.map((c) => c.name));
    const calls = collectSqlCalls(stmt.text, info.name).filter((c) => !cteNames.has(c));

    units.push({
      id: `${filePath}#${info.name}`,
      name: info.name,
      qualifiedName: info.name,
      kind: "function",
      path: filePath,
      startLine: stmt.startLine,
      endLine: stmt.endLine,
      bodyHash: hashBody(stmt.text),
      exported: info.exported,
      calls: [...calls, ...ctes.map((c) => c.name)],
      body: stmt.text,
      ...(info.params ? { params: info.params } : {}),
      ...(info.returnType ? { returnType: info.returnType } : {}),
    });

    units.push(...ctes);
  }

  return units;
}
