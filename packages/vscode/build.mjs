import { build } from "esbuild";
import { cpSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const wasmOut = path.join(require.resolve("tree-sitter-wasms/package.json", { paths: ["../engine"] }), "..", "out");
mkdirSync("dist/wasm", { recursive: true });
for (const f of [
  "tree-sitter-typescript.wasm",
  "tree-sitter-tsx.wasm",
  "tree-sitter-javascript.wasm",
  "tree-sitter-python.wasm",
  "tree-sitter-go.wasm",
  "tree-sitter-rust.wasm",
  "tree-sitter-java.wasm",
]) {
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

// The agent-facing CLI ships beside the extension; the launcher the extension writes into .tracedeck/bin runs it with node.
await build({
  entryPoints: ["../engine/src/cli.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "dist/cli.js",
  define: { "process.env.TRACEDECK_VERSION": JSON.stringify(JSON.parse(readFileSync("package.json", "utf8")).version) },
  banner: { js: "process.env.TRACEDECK_WASM_DIR ??= require('node:path').join(__dirname, 'wasm'); process.env.TRACEDECK_PARSE_WORKER ??= require('node:path').join(__dirname, 'parseWorker.js');" },
  logLevel: "info",
});

// Parse worker threads (one per core, see ParsePool): a separate file because worker_threads loads a path.
await build({
  entryPoints: ["../engine/src/parseWorker.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: "dist/parseWorker.js",
  logLevel: "info",
});
