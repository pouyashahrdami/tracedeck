import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import Parser from "web-tree-sitter";
type Node = Parser.SyntaxNode;
type Language = Parser.Language;
import type { Lang, Unit } from "./types.js";
import { indexSql } from "./indexSql.js";
import { redactSecrets } from "./redact.js";

/** Set TRACEDECK_WASM_DIR (bundled hosts) to a folder holding tree-sitter.wasm and the grammar wasm files. */
function wasmDir(): string {
  if (process.env.TRACEDECK_WASM_DIR) return process.env.TRACEDECK_WASM_DIR;
  const require = createRequire(import.meta.url);
  return path.join(path.dirname(require.resolve("tree-sitter-wasms/package.json")), "out");
}

const WASM: Record<Exclude<Lang, "sql">, string> = {
  typescript: "tree-sitter-typescript.wasm",
  tsx: "tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript.wasm",
  python: "tree-sitter-python.wasm",
};

let initPromise: Promise<void> | undefined;
const languages = new Map<Exclude<Lang, "sql">, Promise<Language>>();

function loadLanguage(lang: Exclude<Lang, "sql">): Promise<Language> {
  initPromise ??= process.env.TRACEDECK_WASM_DIR
    ? Parser.init({ locateFile: (f: string) => path.join(process.env.TRACEDECK_WASM_DIR!, f) })
    : Parser.init();
  let p = languages.get(lang);
  if (!p) {
    p = initPromise.then(() => Parser.Language.load(path.join(wasmDir(), WASM[lang])));
    languages.set(lang, p);
    // A failed load must not stay cached, or one bad attempt breaks that language until reload.
    p.catch(() => { languages.delete(lang); initPromise = undefined; });
  }
  return p;
}

export interface IndexInput {
  path: string;
  source: string;
  lang: Lang;
}

export function hashBody(body: string): string {
  return createHash("sha256").update(body.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16);
}

export async function indexFile(input: IndexInput): Promise<Unit[]> {
  const units = await parseUnits(input);
  // Redact after hashing so cards stay keyed to the real body, but secrets never reach prompts.
  // Duplicate qualified names (redefinitions) get `~2`, `~3`; the first keeps the plain id so existing cards stay valid.
  const seen = new Map<string, number>();
  return units.map((u) => {
    const n = (seen.get(u.id) ?? 0) + 1;
    seen.set(u.id, n);
    return { ...u, id: n > 1 ? `${u.id}~${n}` : u.id, body: redactSecrets(u.body) };
  });
}

async function parseUnits(input: IndexInput): Promise<Unit[]> {
  if (input.lang === "sql") return indexSql(input.path, input.source);
  const language = await loadLanguage(input.lang);
  const parser = new Parser();
  parser.setLanguage(language);
  const tree = parser.parse(input.source);
  if (!tree) return [];
  const units: Unit[] = [];
  const isPy = input.lang === "python";

  const extractSignature = (node: Node, kind: Unit["kind"]) => {
    if (kind === "class") return {};
    const paramsNode = node.childForFieldName("parameters");
    const singleParam = node.childForFieldName("parameter");
    const params = paramsNode
      ? paramsNode.namedChildren.map((c) => c.text.replace(/\s+/g, " ").trim()).filter(Boolean)
      : singleParam
        ? [singleParam.text.trim()]
        : [];
    const retText = node.childForFieldName("return_type")?.text.replace(/^[:\s->]+/, "").trim();
    return { params, ...(retText ? { returnType: retText } : {}) };
  };

  const push = (
    node: Node,
    name: string,
    kind: Unit["kind"],
    owner: string | undefined,
    exported: boolean,
    sigNode: Node = node,
    decorators?: string[],
  ) => {
    const qualifiedName = owner ? `${owner}.${name}` : name;
    units.push({
      id: `${input.path}#${qualifiedName}`,
      name,
      qualifiedName,
      kind,
      path: input.path,
      startLine: node.startPosition.row,
      endLine: node.endPosition.row,
      bodyHash: hashBody(node.text),
      exported,
      calls: collectCalls(node, isPy),
      body: node.text,
      ...extractSignature(sigNode, kind),
      ...(decorators && decorators.length > 0 ? { decorators } : {}),
    });
  };

  const visit = (node: Node, owner: string | undefined, exported: boolean, decorators?: string[]) => {
    for (const child of node.namedChildren) {
      if (!child) continue;
      switch (child.type) {
        case "export_statement":
          visit(child, owner, true);
          break;
        case "decorated_definition": {
          const decs = child.namedChildren
            .filter((c) => c.type === "decorator")
            .map((c) => c.text.trim());
          visit(child, owner, exported, decs);
          break;
        }
        case "function_declaration":
        case "generator_function_declaration":
        case "function_definition": {
          const name = child.childForFieldName("name")?.text;
          if (!name) break;
          push(
            child,
            name,
            owner && isPy ? "method" : "function",
            owner,
            isPy ? !name.startsWith("_") : exported,
            child,
            decorators,
          );
          break;
        }
        case "method_definition": {
          const name = child.childForFieldName("name")?.text;
          if (name) push(child, name, "method", owner, exported, child, decorators);
          break;
        }
        case "class_declaration":
        case "class_definition": {
          const name = child.childForFieldName("name")?.text;
          if (!name) break;
          push(child, name, "class", owner, isPy ? !name.startsWith("_") : exported, child, decorators);
          const body = child.childForFieldName("body");
          if (body) visit(body, owner ? `${owner}.${name}` : name, exported);
          break;
        }
        case "if_statement": {
          if (isPy && !owner) {
            const cond = child.childForFieldName("condition")?.text.trim();
            if (cond && /^__name__\s*==\s*['"]__main__['"]$/.test(cond)) {
              push(child, "__main__", "function", undefined, true);
            }
          }
          break;
        }
        case "lexical_declaration":
        case "variable_declaration": {
          for (const d of child.namedChildren) {
            const value = d?.childForFieldName("value");
            const name = d?.childForFieldName("name")?.text;
            if (d && value && name && (value.type === "arrow_function" || value.type === "function_expression")) {
              push(child, name, "function", owner, exported, value);
            }
          }
          break;
        }
      }
    }
  };

  visit(tree.rootNode, undefined, false);
  tree.delete();
  parser.delete();
  return units;
}

function collectCalls(root: Node, isPy: boolean): string[] {
  const out = new Set<string>();
  const walk = (n: Node) => {
    if (n.type === "call_expression" || n.type === "call") {
      const fn = n.childForFieldName("function");
      if (fn) {
        if (fn.type === "identifier") out.add(fn.text);
        else if (fn.type === "member_expression") {
          const p = fn.childForFieldName("property")?.text;
          if (p) out.add(p);
        } else if (isPy && fn.type === "attribute") {
          const a = fn.childForFieldName("attribute")?.text;
          if (a) out.add(a);
        }
      }
    }
    for (const c of n.namedChildren) if (c) walk(c);
  };
  walk(root);
  return [...out];
}
