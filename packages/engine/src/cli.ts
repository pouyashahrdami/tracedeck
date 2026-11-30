// Agent-facing entry point (run: bun packages/engine/src/cli.ts, or the bundled dist/cli.js): `tracedeck blast <fn>` / `tracedeck review`. Reads and refreshes .tracedeck/units.json, so it
// works with or without the editor open and costs nothing while idle.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  buildGraph, blastRadius, formatBlastMarkdown, buildReviewMarkdown, parseDiffRanges, findUnits, indexFiles,
  loadUnitCache, saveUnitCache, EXT_LANG, IGNORED_DIRS, GENERATED, SECRET, MAX_FILE_BYTES, type IndexFilesInput,
} from "./index.js";

const VERSION = process.env.TRACEDECK_VERSION ?? "dev"; // the bundle bakes in the extension version; see build.mjs

const USAGE = `usage: tracedeck <command> [--json] [--root <dir>]
  blast <function>   what breaks if this function changes (name, Class.method, or path#name)
  review             uncommitted changes (vs HEAD, new files included), riskiest function first
  --root <dir>       project folder to index (default: the git repository around the current directory)`;

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function listSources(root: string): string[] {
  const ignored = new Set(IGNORED_DIRS);
  return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((p) => p && EXT_LANG[path.extname(p)] && !GENERATED.test(p) && !SECRET.test(p) && !p.split("/").some((s) => ignored.has(s)));
}

async function loadIndex(root: string) {
  const dir = path.join(root, ".tracedeck");
  const cache = loadUnitCache(dir, VERSION);
  const inputs: IndexFilesInput[] = [];
  for (const rel of listSources(root)) {
    try {
      const st = statSync(path.join(root, rel));
      if (st.size > MAX_FILE_BYTES) continue;
      inputs.push({ path: rel, lang: EXT_LANG[path.extname(rel)], stamp: `${st.mtimeMs}:${st.size}`, read: () => readFileSync(path.join(root, rel), "utf8") });
    } catch {
      // deleted between ls-files and stat; the next run drops it
    }
  }
  const { units, failed } = await indexFiles(inputs, cache);
  for (const f of failed) console.error(`skipped ${f.path}: ${f.error}`);
  try {
    saveUnitCache(dir, cache, VERSION);
  } catch (err) {
    console.error(`tracedeck: could not save index cache (${err instanceof Error ? err.message : err}); continuing`);
  }
  return { units, graph: buildGraph(units) };
}

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  const rootAt = argv.indexOf("--root");
  const rootArg = rootAt >= 0 ? argv[rootAt + 1] : undefined;
  const [cmd, ...rest] = argv.filter((a, i) => a !== "--json" && i !== rootAt && i !== rootAt + 1 || rootAt < 0 && a !== "--json");
  if ((cmd !== "blast" && cmd !== "review") || (cmd === "blast" && !rest[0]) || (rootAt >= 0 && !rootArg)) {
    console.error(USAGE);
    return 2;
  }
  let root: string;
  try {
    // The editor indexes its workspace folder, which may sit below the git root; the launcher passes it so both share one index.
    root = rootArg ? path.resolve(rootArg) : git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
    git(root, ["rev-parse", "--git-dir"]);
  } catch {
    console.error("tracedeck: run inside a git repository");
    return 1;
  }
  const { units, graph } = await loadIndex(root);

  if (cmd === "review") {
    let diff: string;
    try {
      // Pinned prefixes and renames off: user git config (mnemonicPrefix, noprefix) would otherwise break path matching.
      diff = git(root, ["-c", "core.quotePath=false", "diff", "-U0", "--relative", "--no-color", "--no-ext-diff", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "HEAD"]);
    } catch {
      console.error("tracedeck: cannot diff against HEAD (no commits yet?)");
      return 1;
    }
    const changes = parseDiffRanges(diff);
    // Untracked files are absent from `git diff`; every line of them is new.
    const untracked = new Set(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0"));
    for (const p of listSources(root)) if (untracked.has(p) && !changes.has(p)) changes.set(p, [[0, Number.MAX_SAFE_INTEGER]]);
    console.log(buildReviewMarkdown(units, graph, changes));
    return 0;
  }

  const matches = findUnits(graph, rest[0]);
  if (matches.length === 0) {
    console.error(`tracedeck: no function named "${rest[0]}"`);
    return 1;
  }
  if (matches.length > 1) {
    console.error(`tracedeck: "${rest[0]}" is ambiguous; pass one of:\n${matches.map((u) => `  ${u.id}`).join("\n")}`);
    return 2;
  }
  const r = blastRadius(matches[0].id, graph)!;
  if (json) {
    const ref = (u: { id: string; path: string; startLine: number }) => ({ id: u.id, path: u.path, line: u.startLine + 1 });
    console.log(JSON.stringify({
      target: ref(r.center),
      callers: r.affected.length,
      certain: r.sure,
      entryPoints: r.entryPoints.map((n) => ref(n.unit)),
      files: r.files,
      sensitive: Object.fromEntries(Object.entries(r.sensitive).map(([tag, us]) => [tag, us!.map(ref)])),
    }, null, 2));
  } else {
    console.log(formatBlastMarkdown(r));
  }
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`tracedeck: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  },
);
