import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import {
  buildGraph, blastRadius, formatBlastMarkdown, buildReviewMarkdown, rankChangedUnits, parseDiffRanges, findUnits, indexFiles,
  loadUnitCache, saveUnitCache, EXT_LANG, IGNORED_DIRS, GENERATED, SECRET, MAX_FILE_BYTES, type IndexFilesInput,
} from "./index.js";

const VERSION = process.env.TRACEDECK_VERSION ?? "dev"; // the bundle bakes in the extension version; see build.mjs

const USAGE = `usage: tracedeck <command> [options]
  blast <function>   what breaks if this function changes (name, Class.method, or path#name)
  review             uncommitted changes (vs HEAD, new files included), riskiest function first
options:
  --json             structured output (blast)
  --scope <dir>      the folder this task is meant to touch (review): changes elsewhere are flagged
  --check            with --scope, exit 3 when any changed function is outside it
  --root <dir>       project folder to index (default: the git repository around the current directory)
exit codes: 0 ok, 1 error, 2 bad usage or ambiguous name, 3 --check failed`;

export interface CliResult {
  code: number;
  out: string;
  err: string;
}

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

function listSources(root: string): string[] {
  const ignored = new Set(IGNORED_DIRS);
  return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((p) => p && EXT_LANG[path.extname(p)] && !GENERATED.test(p) && !SECRET.test(p) && !p.split("/").some((s) => ignored.has(s)));
}

async function loadIndex(root: string, warn: (m: string) => void) {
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
  for (const f of failed) warn(`skipped ${f.path}: ${f.error}`);
  try {
    saveUnitCache(dir, cache, VERSION);
  } catch (err) {
    warn(`could not save index cache (${err instanceof Error ? err.message : err}); continuing`);
  }
  return { units, graph: buildGraph(units) };
}

const within = (dir: string, p: string) => p === dir || p.startsWith(dir + path.sep);

/**
 * Which folder to index. `--root` wins. Otherwise `TRACEDECK_ROOT` (the editor's workspace, set by the launcher) applies when
 * the caller is inside it, so a workspace below the git root shares the editor's index. A caller outside it (a subagent in
 * a git worktree, or a shell at the monorepo root) gets its own checkout's git root.
 */
function resolveRoot(rootArg: string | undefined, cwd: string, env: Record<string, string | undefined>): string {
  if (rootArg) return path.resolve(cwd, rootArg);
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  };
  if (env.TRACEDECK_ROOT && within(real(env.TRACEDECK_ROOT), real(cwd))) return path.resolve(env.TRACEDECK_ROOT);
  return git(cwd, ["rev-parse", "--show-toplevel"]).trim();
}

export async function run(argv: string[], cwd: string, env: Record<string, string | undefined>): Promise<CliResult> {
  let out = "";
  let err = "";
  const log = (s: string) => (out += s + "\n");
  const warn = (s: string) => (err += `tracedeck: ${s}\n`);
  const result = (code: number): CliResult => ({ code, out, err });
  const usage = () => {
    err += USAGE + "\n";
    return result(2);
  };

  const flags = { json: false, check: false, root: undefined as string | undefined, scope: undefined as string | undefined };
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") flags.json = true;
    else if (a === "--check") flags.check = true;
    else if (a === "--root" || a === "--scope") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) return usage();
      flags[a === "--root" ? "root" : "scope"] = v;
    } else if (a.startsWith("--")) return usage();
    else pos.push(a);
  }
  const [cmd, query] = pos;
  if ((cmd !== "blast" && cmd !== "review") || (cmd === "blast" && !query) || (flags.check && !flags.scope)) return usage();

  let root: string;
  try {
    root = resolveRoot(flags.root, cwd, env);
    git(root, ["rev-parse", "--git-dir"]);
  } catch {
    warn("run inside a git repository");
    return result(1);
  }
  const { units, graph } = await loadIndex(root, warn);

  if (cmd === "review") {
    let diff: string;
    try {
      // Pinned prefixes and renames off: user git config (mnemonicPrefix, noprefix) would otherwise break path matching.
      diff = git(root, ["-c", "core.quotePath=false", "diff", "-U0", "--relative", "--no-color", "--no-ext-diff", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", "HEAD"]);
    } catch {
      warn("cannot diff against HEAD (no commits yet?)");
      return result(1);
    }
    const changes = parseDiffRanges(diff);
    // Untracked files are absent from `git diff`; every line of them is new.
    const untracked = new Set(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0"));
    for (const p of listSources(root)) if (untracked.has(p) && !changes.has(p)) changes.set(p, [[0, Number.MAX_SAFE_INTEGER]]);
    log(buildReviewMarkdown(units, graph, changes, { scope: flags.scope }));
    if (flags.check) {
      const scope = flags.scope!.replace(/^\.?\/+|\/+$/g, "");
      const outside = rankChangedUnits(units, graph, changes).filter((r) => r.u.path !== scope && !r.u.path.startsWith(scope + "/"));
      if (outside.length) {
        warn(`${outside.length} changed function(s) outside ${scope}/, first: ${outside[0].u.qualifiedName} (${outside[0].u.path})`);
        return result(3);
      }
    }
    return result(0);
  }

  const matches = findUnits(graph, query);
  if (matches.length === 0) {
    warn(`no function named "${query}"`);
    return result(1);
  }
  if (matches.length > 1) {
    warn(`"${query}" is ambiguous; pass one of:\n${matches.map((u) => `  ${u.id}`).join("\n")}`);
    return result(2);
  }
  const r = blastRadius(matches[0].id, graph)!;
  if (flags.json) {
    const ref = (u: { id: string; path: string; startLine: number }) => ({ id: u.id, path: u.path, line: u.startLine + 1 });
    log(JSON.stringify({
      target: ref(r.center),
      callers: r.affected.length,
      certain: r.sure,
      entryPoints: r.entryPoints.map((n) => ref(n.unit)),
      files: r.files,
      sensitive: Object.fromEntries(Object.entries(r.sensitive).map(([tag, us]) => [tag, us!.map(ref)])),
    }, null, 2));
  } else {
    log(formatBlastMarkdown(r));
  }
  return result(0);
}
