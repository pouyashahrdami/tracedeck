export type Lang = "typescript" | "tsx" | "javascript" | "python" | "sql" | "go" | "rust" | "java";

export interface Unit {
  /** Stable id: `<path>#<qualifiedName>` */
  id: string;
  name: string;
  qualifiedName: string;
  kind: "function" | "method" | "class";
  path: string;
  /** 0-based inclusive line range */
  startLine: number;
  endLine: number;
  /** Hash of the whitespace-normalized body */
  bodyHash: string;
  exported: boolean;
  /** Names called from within the body (unresolved, by identifier) */
  calls: string[];
  /** Raw source text of the unit */
  body: string;
  /** Parameter signatures extracted from the AST (empty for classes/no-arg functions) */
  params?: string[];
  /** Return type annotation extracted from the AST, if present */
  returnType?: string;
  /** Decorators attached to the unit (e.g. Python @app.get) */
  decorators?: string[];
  /** File-level imported symbol -> module specifier, used for import-aware call resolution */
  imports?: Record<string, string>;
}
