import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const wasmOut = path.join(require.resolve("tree-sitter-wasms/package.json", { paths: ["../engine"] }), "..", "out");
mkdirSync("dist/wasm", { recursive: true });
for (const f of ["tree-sitter-typescript.wasm", "tree-sitter-tsx.wasm", "tree-sitter-javascript.wasm", "tree-sitter-python.wasm"]) {
  cpSync(path.join(wasmOut, f), path.join("dist/wasm", f));
}
cpSync(path.join(require.resolve("web-tree-sitter/package.json", { paths: ["../engine"] }), "..", "tree-sitter.wasm"), "dist/wasm/tree-sitter.wasm");

await build({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "dist/extension.js",
  external: ["vscode"],
  sourcemap: true,
  logLevel: "info",
});
