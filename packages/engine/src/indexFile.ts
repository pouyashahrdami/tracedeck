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
  go: "tree-sitter-go.wasm",
  rust: "tree-sitter-rust.wasm",
  java: "tree-sitter-java.wasm",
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
  const lang = input.lang;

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

  const fileImports = extractImports(tree.rootNode, isPy);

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
      ...(Object.keys(fileImports).length > 0 ? { imports: fileImports } : {}),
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
          const isExp =
            lang === "go" ? /^[A-Z]/.test(name) : isPy ? !name.startsWith("_") : exported;
          push(
            child,
            name,
            owner && isPy ? "method" : "function",
            owner,
            isExp,
            child,
            decorators,
          );
          break;
        }
        case "method_declaration": {
          const name = child.childForFieldName("name")?.text;
          if (!name) break;
          if (lang === "go") {
            const recv = child.childForFieldName("receiver")?.text ?? "";
            const recvType = recv.match(/\*?\s*([A-Za-z_]\w*)\s*\)$/)?.[1];
            push(child, name, "method", recvType ?? owner, /^[A-Z]/.test(name), child, decorators);
          } else {
            const mods = child.namedChildren.find((c) => c.type === "modifiers")?.text ?? "";
            const isExp = /\bpublic\b/.test(mods);
            push(child, name, "method", owner, isExp, child, decorators);
          }
          break;
        }
        case "constructor_declaration": {
          const name = child.childForFieldName("name")?.text;
          if (!name) break;
          const mods = child.namedChildren.find((c) => c.type === "modifiers")?.text ?? "";
          push(child, name, "method", owner, /\bpublic\b/.test(mods), child, decorators);
          break;
        }
        case "type_declaration": {
          if (lang === "go") {
            for (const spec of child.namedChildren) {
              if (spec?.type !== "type_spec") continue;
              const name = spec.childForFieldName("name")?.text;
              const typeNode = spec.childForFieldName("type");
              if (name && (typeNode?.type === "struct_type" || typeNode?.type === "interface_type")) {
                push(spec, name, "class", owner, /^[A-Z]/.test(name), spec);
              }
            }
          }
          break;
        }
        case "function_item": {
          const name = child.childForFieldName("name")?.text;
          if (!name) break;
          const isPub = child.namedChildren.some((c) => c.type === "visibility_modifier");
          push(child, name, owner ? "method" : "function", owner, isPub, child, decorators);
          break;
        }
        case "struct_item":
        case "enum_item":
        case "trait_item": {
          const name = child.childForFieldName("name")?.text;
          if (!name) break;
          const isPub = child.namedChildren.some((c) => c.type === "visibility_modifier");
          push(child, name, "class", owner, isPub, child, decorators);
          break;
        }
        case "impl_item": {
          const typeName = child.childForFieldName("type")?.text.replace(/<.*>$/, "").trim();
          const body = child.childForFieldName("body");
          if (typeName && body) visit(body, owner ? `${owner}.${typeName}` : typeName, exported);
          break;
        }
        case "method_definition": {
          const name = child.childForFieldName("name")?.text;
          if (name) push(child, name, "method", owner, exported, child, decorators);
          break;
        }
        case "public_field_definition":
        case "field_definition": {
          const value = child.childForFieldName("value");
          const name = child.childForFieldName("name")?.text;
          if (value && name && (value.type === "arrow_function" || value.type === "function_expression")) {
            push(child, name, "method", owner, exported, value, decorators);
          }
          break;
        }
        case "class_declaration":
        case "class_definition":
        case "interface_declaration":
        case "enum_declaration": {
          const name = child.childForFieldName("name")?.text;
          if (!name) break;
          const mods = child.namedChildren.find((c) => c.type === "modifiers")?.text ?? "";
          const isExp = lang === "java" ? /\bpublic\b/.test(mods) : isPy ? !name.startsWith("_") : exported;
          push(child, name, "class", owner, isExp, child, decorators);
          const body = child.childForFieldName("body");
          if (body) visit(body, owner ? `${owner}.${name}` : name, isExp);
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
            if (!d || !value || !name) continue;
            if (value.type === "arrow_function" || value.type === "function_expression") {
              push(d, name, "function", owner, exported, value);
            } else if (value.type === "object") {
              const objOwner = owner ? `${owner}.${name}` : name;
              for (const prop of value.namedChildren) {
                if (!prop) continue;
                if (prop.type === "method_definition") {
                  const mName = prop.childForFieldName("name")?.text;
                  if (mName) push(prop, mName, "method", objOwner, exported, prop);
                } else if (prop.type === "pair") {
                  const pKey = prop.childForFieldName("key")?.text;
                  const pVal = prop.childForFieldName("value");
                  if (pKey && pVal && (pVal.type === "arrow_function" || pVal.type === "function_expression")) {
                    push(prop, pKey, "method", objOwner, exported, pVal);
                  }
                }
              }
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
        } else if (fn.type === "selector_expression" || fn.type === "field_expression") {
          const f = fn.childForFieldName("field")?.text;
          if (f) out.add(f);
        } else if (fn.type === "scoped_identifier") {
          const s = fn.childForFieldName("name")?.text;
          if (s) out.add(s);
        } else if (isPy && fn.type === "attribute") {
          const a = fn.childForFieldName("attribute")?.text;
          if (a) out.add(a);
        }
      }
    } else if (n.type === "method_invocation") {
      const name = n.childForFieldName("name")?.text;
      if (name) out.add(name);
    }
    for (const c of n.namedChildren) if (c) walk(c);
  };
  walk(root);
  return [...out];
}

function extractImports(root: Node, isPy: boolean): Record<string, string> {
  const imports: Record<string, string> = {};
  for (const child of root.namedChildren) {
    if (!child) continue;
    if (!isPy && child.type === "import_statement") {
      const src = child.childForFieldName("source")?.text.replace(/^['"]|['"]$/g, "");
      if (!src) continue;
      const walkClause = (n: Node) => {
        if (n.type === "import_specifier") {
          const alias = n.childForFieldName("alias")?.text ?? n.childForFieldName("name")?.text;
          if (alias) imports[alias] = src;
          return;
        }
        if (n.type === "namespace_import") {
          const id = n.namedChildren.find((c) => c?.type === "identifier")?.text;
          if (id) imports[id] = src;
          return;
        }
        if (n.type === "import_clause") {
          for (const c of n.namedChildren) {
            if (!c) continue;
            if (c.type === "identifier") imports[c.text] = src;
            else walkClause(c);
          }
          return;
        }
        for (const c of n.namedChildren) if (c) walkClause(c);
      };
      walkClause(child);
    } else if (isPy && child.type === "import_from_statement") {
      const modNode = child.childForFieldName("module_name");
      const mod = modNode?.text;
      if (!mod) continue;
      for (const c of child.namedChildren) {
        if (!c || c === modNode) continue;
        if (c.type === "dotted_name") {
          imports[c.text] = mod;
        } else if (c.type === "aliased_import") {
          const alias = c.childForFieldName("alias")?.text ?? c.childForFieldName("name")?.text;
          if (alias) imports[alias] = mod;
        }
      }
    }
  }
  return imports;
}
