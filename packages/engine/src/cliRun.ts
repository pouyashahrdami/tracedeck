import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { cpus } from "node:os";
import path from "node:path";
import {
  buildGraph, blastRadius, indexFile, computeSignals, type SensitiveTag, type Level, formatBlastMarkdown, buildReviewMarkdown, impactedTests, buildMapMarkdown, formatSearch, formatHubs, formatDead, formatCycles, formatPath, formatFlow, rankChangedUnits, triage, loadVerdict, parseDiffRanges, findUnits, indexFiles,
  loadUnitCache, saveUnitCache, EXT_LANG, IGNORED_DIRS, GENERATED, SECRET, MAX_FILE_BYTES, loadIgnore, createParsePool, type IndexFilesInput, type Unit,
} from "./index.js";

const VERSION = process.env.TRACEDECK_VERSION ?? "dev"; // the bundle bakes in the extension version; see build.mjs

const USAGE = `usage: tracedeck <command> [options]
  blast <function>   what breaks if this function changes (name, Class.method, or path#name)
  review             uncommitted changes (vs HEAD, new files included), riskiest function first; --base <ref> reviews a whole branch
  tests              test files that reach your uncommitted changes (run these first)
  map                orientation for a big repo: areas, entry points, hubs, risky code, health
  flow <function>    the call tree below a function (--up: who reaches it instead)
  path <from> <to>   the shortest chain of calls from one function to another
  find <text>        functions whose name or path matches (camelCase, snake_case and partial words)
  hubs               the most important functions (PageRank over the call graph)
  dead               functions nothing calls and exports nobody uses
  cycles             circular dependencies between files and functions
options:
  --focus <path|fn>  map: rank what matters around this file, folder or function
  --limit <n>        cap the list (find, hubs, dead, cycles, map)
  --base <ref>       review/tests: compare with where this branch left <ref> (e.g. main) instead of HEAD, so committed work on the branch is included
  --json             structured output (blast, review)
  --up               flow: show callers instead of callees
  --scope <dir>      the folder this task is meant to touch (review): changes elsewhere are flagged
  --forbid <tags>    new effects not allowed (review): any, or a list of database,network,filesystem,payment,auth,exec.
                     A changed function that gains one of them versus HEAD (or a new function that has one) is a violation
  --max-risk <level> highest risk level allowed on a changed function: low, medium or high
  --require-verdict  review rule: every MEDIUM or HIGH changed function must be assessed in .tracedeck/verdict.json (the AI's judgment; see the skill)
  --check            exit 3 when any rule (--scope, --forbid, --max-risk, --require-verdict) is violated; needs at least one rule
  --root <dir>       project folder to index (default: the git repository around the current directory)
exit codes: 0 ok, 1 error, 2 bad usage or ambiguous name, 3 a --check rule was violated`;

export interface CliResult {
  code: number;
  out: string;
  err: string;
}

const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

function listSources(root: string): string[] {
  const ignored = new Set(IGNORED_DIRS);
  const rules = loadIgnore(root);
  return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter((p) => p && EXT_LANG[path.extname(p)] && !GENERATED.test(p) && !SECRET.test(p) && !p.split("/").some((s) => ignored.has(s)) && !rules.ignores(p));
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
  // The bundled CLI points at its worker file; without it (tests, bun) parsing stays in-process.
  const workerFile = process.env.TRACEDECK_PARSE_WORKER;
  const pool = workerFile ? createParsePool(workerFile, Math.max(1, Math.min(4, cpus().length - 1))) : undefined;
  let indexed;
  try {
    indexed = await indexFiles(inputs, cache, { pool });
  } finally {
    await pool?.close();
  }
  const { units, failed } = indexed;
  for (const f of failed) warn(`skipped ${f.path}: ${f.error}`);
  try {
    saveUnitCache(dir, cache, VERSION);
  } catch (err) {
    warn(`could not save index cache (${err instanceof Error ? err.message : err}); continuing`);
  }
  return { units, graph: buildGraph(units) };
}

const TAGS: readonly SensitiveTag[] = ["database", "network", "filesystem", "payment", "auth", "exec"];
const LEVEL_RANK: Record<Level, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

/** Effect tags per unit id as of HEAD; an empty map when the file did not exist or cannot be parsed there. */
async function headTags(root: string, rel: string, ref: string): Promise<Map<string, Set<SensitiveTag>>> {
  const lang = EXT_LANG[path.extname(rel)];
  let source: string;
  try {
    source = git(root, ["show", `${ref}:./${rel}`]);
  } catch (err) {
    // Only "no such file at HEAD" means a new file; anything else must not read as "every effect is new".
    if (/does not exist|exists on disk, but not in/.test(String((err as { stderr?: unknown }).stderr))) return new Map();
    throw err;
  }
  const units = await indexFile({ path: rel, source, lang });
  const none = buildGraph(units);
  return new Map(units.map((u) => [u.id, new Set(computeSignals(u, none).sensitive)]));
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
      return realpathSync.native(p);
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

  const flags = { limit: undefined as string | undefined, json: false, up: false, base: undefined as string | undefined, focus: undefined as string | undefined, check: false, requireVerdict: false, root: undefined as string | undefined, scope: undefined as string | undefined, forbid: undefined as string | undefined, maxRisk: undefined as string | undefined };
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") flags.json = true;
    else if (a === "--check") flags.check = true;
    else if (a === "--require-verdict") flags.requireVerdict = true;
    else if (a === "--up") flags.up = true;
    else if (a === "--limit" || a === "--focus" || a === "--base" || a === "--root" || a === "--scope" || a === "--forbid" || a === "--max-risk") {
      const v = argv[++i];
      if (!v || v.startsWith("--")) return usage();
      flags[a === "--max-risk" ? "maxRisk" : (a.slice(2) as "root" | "scope" | "forbid" | "limit" | "focus" | "base")] = v;
    } else if (a.startsWith("--")) return usage();
    else pos.push(a);
  }
  const [cmd, query, query2] = pos;
  const forbid = flags.forbid === undefined ? [] : flags.forbid === "any" ? [...TAGS] : flags.forbid.split(",");
  const maxRisk = flags.maxRisk?.toUpperCase() as Level | undefined;
  if (
    !["blast", "review", "tests", "map", "find", "hubs", "dead", "cycles", "flow", "path"].includes(cmd) || ((cmd === "blast" || cmd === "find" || cmd === "flow" || cmd === "path") && !query) || (cmd === "path" && !query2) ||
    (flags.limit !== undefined && !(Number(flags.limit) >= 1)) ||
    (flags.check && !flags.scope && !flags.forbid && !maxRisk && !flags.requireVerdict) ||
    ((flags.forbid || maxRisk || flags.requireVerdict) && !flags.check) || // a rule that only prints would look like a passing gate
    forbid.some((t) => !TAGS.includes(t as SensitiveTag)) ||
    (maxRisk !== undefined && !(maxRisk in LEVEL_RANK))
  ) return usage();

  let root: string;
  try {
    root = resolveRoot(flags.root, cwd, env);
    git(root, ["rev-parse", "--git-dir"]);
  } catch {
    warn("run inside a git repository");
    return result(1);
  }
  const { units, graph } = await loadIndex(root, warn);

  const limit = flags.limit === undefined ? undefined : Math.floor(Number(flags.limit));
  if (cmd === "map") log(buildMapMarkdown(graph, limit, flags.focus));
  else if (cmd === "find") log(formatSearch(graph, query, limit));
  else if (cmd === "hubs") log(formatHubs(graph, limit));
  else if (cmd === "dead") log(formatDead(graph, limit));
  else if (cmd === "cycles") log(formatCycles(graph, limit));
  if (["map", "find", "hubs", "dead", "cycles"].includes(cmd)) return result(0);

  if (cmd === "review" || cmd === "tests") {
    let diff: string;
    let baseRef = "HEAD";
    if (flags.base) {
      try {
        baseRef = git(root, ["merge-base", flags.base, "HEAD"]).trim();
      } catch {
        warn(`no common ancestor with "${flags.base}"`);
        return result(1);
      }
    }
    try {
      // Pinned prefixes and renames off: user git config (mnemonicPrefix, noprefix) would otherwise break path matching.
      diff = git(root, ["-c", "core.quotePath=false", "diff", "-U0", "--relative", "--no-color", "--no-ext-diff", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", baseRef]);
    } catch {
      warn(`cannot diff against ${flags.base ?? "HEAD"} (no commits yet, or no such ref?)`);
      return result(1);
    }
    const changes = parseDiffRanges(diff);
    // Untracked files are absent from `git diff`; every line of them is new.
    const untracked = new Set(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0"));
    for (const p of listSources(root)) if (untracked.has(p) && !changes.has(p)) changes.set(p, [[0, Number.MAX_SAFE_INTEGER]]);
    if (cmd === "tests") {
      const t = impactedTests(units, graph, changes);
      log(t.testFiles.length ? t.testFiles.join("\n") : "no test reaches the changed functions");
      return result(0);
    }
    const loaded = loadVerdict(path.join(root, ".tracedeck"), root, units);
    if (loaded.problem) warn(`ignoring ${loaded.problem}`);
    if (loaded.verdict?.unknown.length) warn(`verdict names units not in the index (typo or renamed?): ${loaded.verdict.unknown.join(", ")}`);
    const verdict = loaded.verdict;
    const ranked = rankChangedUnits(units, graph, changes);
    if (flags.json) {
      const tests = impactedTests(units, graph, changes).byUnit;
      log(JSON.stringify(triage(ranked, verdict).map((r) => {
        const blast = blastRadius(r.u.id, graph);
        return {
          id: r.u.id, path: r.u.path, line: r.u.startLine + 1, level: r.level, staticLevel: r.c.level, score: r.c.score, reasons: r.c.reasons, effects: r.sens,
          reaches: blast?.affected.length ?? 0, entryPoints: blast?.entryPoints.length ?? 0, tests: tests.get(r.u.id) ?? [],
          ai: r.ai ?? null, notes: r.notes,
        };
      }), null, 2));
    } else {
      log(buildReviewMarkdown(units, graph, changes, { scope: flags.scope, verdict }));
    }
    if (flags.check) {
      const violations: string[] = [];
      if (flags.requireVerdict) {
        // Self-contained on purpose: this text is all an agent sees when a Stop hook blocks it, and the skill may not be installed.
        if (!verdict) {
          if (ranked.length) violations.push(`no usable ${path.join(".tracedeck", "verdict.json")}. Read the diff of each changed function, then write it as {"base":"HEAD","items":[{"unit":"<id>","level":"LOW|MEDIUM|HIGH","why":"<one line: what breaks or who is hurt if this change is wrong>","check":"<what a human should verify, or empty>"}]} with one item per changed function. Ids: ${ranked.slice(0, 30).map((r) => r.u.id).join(", ")}`);
        }
        else for (const r of triage(ranked, verdict)) if (!r.ai && r.c.level !== "LOW") violations.push(`${r.c.level} function not assessed by AI: ${r.u.qualifiedName} (${r.u.path})`);
      }
      if (flags.scope) {
        const scope = flags.scope.replace(/^\.?\/+|\/+$/g, "");
        for (const r of ranked) if (r.u.path !== scope && !r.u.path.startsWith(scope + "/")) violations.push(`outside ${scope}/: ${r.u.qualifiedName} (${r.u.path})`);
      }
      if (maxRisk) {
        for (const r of ranked) if (LEVEL_RANK[r.c.level] > LEVEL_RANK[maxRisk]) violations.push(`risk ${r.c.level} above ${maxRisk}: ${r.u.qualifiedName} (${r.u.path})`);
      }
      if (forbid.length) {
        const before = new Map<string, Map<string, Set<SensitiveTag>>>();
        for (const r of ranked) {
          if (!before.has(r.u.path)) before.set(r.u.path, await headTags(root, r.u.path, baseRef));
          const had = before.get(r.u.path)!.get(r.u.id) ?? new Set<SensitiveTag>();
          const gained = r.sens.filter((t) => forbid.includes(t) && !had.has(t));
          if (gained.length) violations.push(`new effect ${gained.join(", ")}: ${r.u.qualifiedName} (${r.u.path})`);
        }
      }
      if (violations.length) {
        warn(`${violations.length} rule violation(s):\n${violations.map((v) => `  ${v}`).join("\n")}`);
        return result(3);
      }
    }
    return result(0);
  }

  const resolveOne = (q: string): Unit | undefined => {
    const matches = findUnits(graph, q);
    if (matches.length === 0) warn(`no function named "${q}"`);
    else if (matches.length > 1) warn(`"${q}" is ambiguous; pass one of:\n${matches.map((u) => `  ${u.id}`).join("\n")}`);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const target = resolveOne(query);
  const target2 = cmd === "path" && target ? resolveOne(query2) : undefined;
  if (!target || (cmd === "path" && !target2)) return result(err.includes("ambiguous") ? 2 : 1);
  if (cmd === "flow") {
    log(formatFlow(graph, target, flags.up));
    return result(0);
  }
  if (cmd === "path") {
    log(formatPath(graph, target, target2!));
    return result(0);
  }
  const r = blastRadius(target.id, graph)!;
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
