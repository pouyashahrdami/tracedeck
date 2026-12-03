import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "../src/cliRun.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
const put = (root: string, rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

let tmp: string;
let repo: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "td-cli-")));
  repo = path.join(tmp, "repo");
  mkdirSync(repo);
  sh(repo, "init", "-q");
  sh(repo, "config", "user.email", "t@t.t");
  sh(repo, "config", "user.name", "t");
  sh(repo, "config", "commit.gpgsign", "false");
  put(repo, "billing/pay.ts", 'export function pay() { fetch("/charge"); }\n');
  put(repo, "app/main.ts", "export function main() { pay(); }\nexport function save() {}\n");
  put(repo, "app/other.ts", "export function save() {}\n");
  sh(repo, "add", ".");
  sh(repo, "commit", "-qm", "init");
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const cli = (argv: string[], cwd = repo, env: Record<string, string> = {}) => run(argv, cwd, env);

describe("blast", () => {
  it("prints markdown and structured JSON", async () => {
    const md = await cli(["blast", "pay"]);
    expect(md.code).toBe(0);
    expect(md.out).toContain("main");
    const j = JSON.parse((await cli(["blast", "pay", "--json"])).out);
    expect(j.target.id).toBe("billing/pay.ts#pay");
    expect(j.entryPoints.map((e: { id: string }) => e.id)).toContain("app/main.ts#main");
    expect(j.sensitive.network).toBeDefined();
  });

  it("fails clearly on unknown, ambiguous, malformed and non-repo input", async () => {
    expect((await cli(["blast", "nope"])).code).toBe(1);
    const amb = await cli(["blast", "save"]);
    expect(amb.code).toBe(2);
    expect(amb.err).toContain("app/main.ts#save");
    expect(amb.err).toContain("app/other.ts#save");
    expect((await cli(["blast"])).code).toBe(2);
    expect((await cli(["blast", "pay", "--bogus"])).code).toBe(2);
    expect((await cli(["blast", "pay", "--root"])).code).toBe(2);
    expect((await cli(["review", "--check"])).code).toBe(2);
    expect((await cli(["blast", "pay"], tmp)).code).toBe(1);
  });

  it("notices edits after the cache was written", async () => {
    await cli(["blast", "pay"]);
    put(repo, "app/late.ts", "export function late() { pay(); }\n");
    const j = JSON.parse((await cli(["blast", "pay", "--json"])).out);
    expect(j.files).toContain("app/late.ts");
  });
});

describe("review", () => {
  it("ranks modified and untracked functions, whatever the git diff prefix config", async () => {
    sh(repo, "config", "diff.mnemonicPrefix", "true");
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/other"); }\n');
    put(repo, "billing/fresh.ts", 'export function fresh() { fetch("/new"); }\n');
    const r = await cli(["review"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("`pay`");
    expect(r.out).toContain("`fresh`");
  });

  it("--scope flags and --check fails on edits outside the goal", async () => {
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/other"); }\n');
    put(repo, "app/other.ts", "export function save() { return 1; }\n");
    const bad = await cli(["review", "--scope", "billing", "--check"]);
    expect(bad.code).toBe(3);
    expect(bad.err).toContain("app/other.ts");
    expect(bad.out).toContain("outside scope");
    sh(repo, "checkout", "--", "app/other.ts");
    expect((await cli(["review", "--scope", "./billing/", "--check"])).code).toBe(0);
  });

  it("--forbid fails only on effects gained versus HEAD", async () => {
    // pay already used the network: touching it again is not a new effect
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/other"); }\n');
    expect((await cli(["review", "--forbid", "network", "--check"])).code).toBe(0);
    // gaining exec is
    put(repo, "billing/pay.ts", 'import { execSync } from "child_process";\nexport function pay() { fetch("/other"); execSync("rm -rf x"); }\n');
    const gain = await cli(["review", "--forbid", "exec,payment", "--check"]);
    expect(gain.code).toBe(3);
    expect(gain.err).toContain("new effect exec");
    expect(gain.err).toContain("pay");
    // a brand-new function that talks to the network counts as a new effect
    sh(repo, "checkout", "--", "billing/pay.ts");
    put(repo, "app/fresh.ts", 'export function fresh() { fetch("/new"); }\n');
    expect((await cli(["review", "--forbid", "any", "--check"])).code).toBe(3);
    expect((await cli(["review", "--forbid", "exec", "--check"])).code).toBe(0);
  });

  it("--max-risk fails when a changed function is riskier than allowed", async () => {
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/other"); stripe.charge(1); db.query("x"); }\n');
    const level = /`pay`[^\n]*\): (LOW|MEDIUM|HIGH)/.exec((await cli(["review"])).out)?.[1];
    expect(level === "MEDIUM" || level === "HIGH").toBe(true); // the rule below is only meaningful above LOW
    const r = await cli(["review", "--max-risk", "low", "--check"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain(`risk ${level}`);
    expect((await cli(["review", "--max-risk", "high", "--check"])).code).toBe(0);
  });

  it("rejects rules without --check, and unknown rule values", async () => {
    expect((await cli(["review", "--forbid", "any"])).code).toBe(2);
    expect((await cli(["review", "--max-risk", "high"])).code).toBe(2);
    expect((await cli(["review", "--forbid", "telepathy", "--check"])).code).toBe(2);
    expect((await cli(["review", "--max-risk", "extreme", "--check"])).code).toBe(2);
  });

  it("reports a repo with no commits instead of a raw git error", async () => {
    const empty = path.join(tmp, "empty");
    mkdirSync(empty);
    sh(empty, "init", "-q");
    const r = await cli(["review"], empty);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no commits");
  });
});

describe("roots, worktrees and parallel callers", () => {
  it("a workspace below the git root shares one index through TRACEDECK_ROOT", async () => {
    const ws = path.join(repo, "app");
    const env = { TRACEDECK_ROOT: ws };
    const j = JSON.parse((await cli(["blast", "main", "--json"], path.join(ws), env)).out);
    expect(j.target.id).toBe("main.ts#main"); // ids relative to the workspace, as the editor writes them
    expect(readdirSync(path.join(ws, ".tracedeck"))).toContain("units.json");
    expect(() => readdirSync(path.join(repo, ".tracedeck"))).toThrow();
  });

  it("a subagent in a git worktree sees its own checkout, not the editor's", async () => {
    const wt = path.join(tmp, "wt");
    sh(repo, "worktree", "add", "-q", "-b", "agent", wt);
    put(wt, "billing/pay.ts", 'export function pay() { fetch("/changed"); }\nexport function onlyInWorktree() {}\n');
    const env = { TRACEDECK_ROOT: repo }; // what the launcher sets
    const j = JSON.parse((await cli(["blast", "onlyInWorktree", "--json"], wt, env)).out);
    expect(j.target.path).toBe("billing/pay.ts");
    expect((await cli(["blast", "onlyInWorktree"], repo, env)).code).toBe(1);
    const r = await cli(["review", "--scope", "billing", "--check"], wt, env);
    expect(r.code).toBe(0);
  });

  it("parallel runs agree and leave one valid cache and no temp files", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => cli(["blast", "pay", "--json"])));
    expect(new Set(results.map((r) => r.out)).size).toBe(1);
    expect(results.every((r) => r.code === 0)).toBe(true);
    expect(readdirSync(path.join(repo, ".tracedeck"))).toEqual(["units.json"]);
    const lines = readFileSync(path.join(repo, ".tracedeck", "units.json"), "utf8").trimEnd().split("\n");
    expect(() => lines.forEach((l) => JSON.parse(l))).not.toThrow(); // header line + one line per file, none torn
  });
});

describe("exploration commands", () => {
  it("map orients: areas, entry points, health", async () => {
    const r = await cli(["map"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("# Codebase map");
    expect(r.out).toContain("main");
    expect(r.out).toContain("## Health");
  });

  it("find matches partial and cased names, hubs and dead list, limit validates", async () => {
    expect((await cli(["find", "PAY"])).out).toContain("billing/pay.ts:1");
    expect((await cli(["find", "zzz"])).out).toContain("No function matches");
    expect((await cli(["hubs", "--limit", "1"])).out).toContain("pay");
    expect((await cli(["dead"])).out).toContain("Unreferenced");
    expect((await cli(["cycles"])).out).toContain("None found");
    expect((await cli(["find"])).code).toBe(2);
    expect((await cli(["hubs", "--limit", "0"])).code).toBe(2);
  });

  it("tests lists test files reaching uncommitted changes", async () => {
    put(repo, "tests/pay.test.ts", "export function t() { pay(); }\n");
    sh(repo, "add", ".");
    sh(repo, "commit", "-qm", "t");
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/charge2"); }\n');
    expect((await cli(["tests"])).out.trim()).toBe("tests/pay.test.ts");
    sh(repo, "checkout", "--", ".");
    expect((await cli(["tests"])).out).toContain("no test reaches");
  });
});

describe(".tracedeckignore", () => {
  it("keeps listed folders out of every command", async () => {
    expect((await cli(["find", "pay"])).out).toContain("billing/pay.ts");
    put(repo, ".tracedeckignore", "billing/\n");
    expect((await cli(["find", "pay"])).out).toContain("No function matches");
  });
});

describe("flow and path", () => {
  it("shows the call tree both ways and the shortest path", async () => {
    expect((await cli(["flow", "main"])).out).toContain("`pay`");
    expect((await cli(["flow", "pay", "--up"])).out).toContain("`main`");
    const p = await cli(["path", "main", "pay"]);
    expect(p.out).toContain("main reaches pay in 1 call");
    expect((await cli(["path", "pay", "main"])).out).toContain("No call path");
    expect((await cli(["path", "main"])).code).toBe(2);
    expect((await cli(["flow", "save"])).code).toBe(2);
    expect((await cli(["path", "main", "nope"])).code).toBe(1);
  });
});

describe("--base", () => {
  it("reviews work already committed on the branch", async () => {
    sh(repo, "tag", "base");
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/charge"); fetch("/audit"); }\n');
    sh(repo, "commit", "-qam", "more");
    expect((await cli(["review"])).out).not.toContain("billing/pay.ts");
    const r = await cli(["review", "--base", "base"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("billing/pay.ts");
    expect((await cli(["review", "--base", "no-such-ref"])).code).toBe(1);
    // a rule is judged against the base too: the committed edit added nothing forbidden, a new exec would
    expect((await cli(["review", "--base", "base", "--check", "--forbid", "exec"])).code).toBe(0);
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/charge"); execSync("rm"); }\n');
    sh(repo, "commit", "-qam", "exec");
    expect((await cli(["review", "--base", "base", "--check", "--forbid", "exec"])).code).toBe(3);
  });
});

describe("AI verdict", () => {
  const verdict = (items: object[]) => put(repo, ".tracedeck/verdict.json", JSON.stringify({ items }));
  const edit = () => {
    put(repo, "billing/pay.ts", 'export function pay() { fetch("/other"); stripe.charge(1); db.query("x"); }\n');
    put(repo, "app/other.ts", "export function save() { return 1; }\n");
  };

  it("orders by the AI's level, labels downgrades and shows its reasons", async () => {
    edit();
    verdict([
      { unit: "billing/pay.ts#pay", level: "LOW", why: "only the URL changed", check: "" },
      { unit: "app/other.ts#save", level: "HIGH", why: "callers rely on the old return", check: "grep callers" },
    ]);
    const r = await cli(["review"]);
    expect(r.out.indexOf("`save`")).toBeLessThan(r.out.indexOf("`pay`"));
    expect(r.out).toContain("AI: callers rely on the old return");
    expect(r.out).toContain("check: grep callers");
    expect(r.out).toMatch(/AI downgraded from (MEDIUM|HIGH)/);
    expect(r.out).toContain("AI raised from LOW");
    expect(r.out).toContain("AI verdict: 1 HIGH, 0 MEDIUM, 1 LOW, 0 not assessed");
  });

  it("review --json carries the ids an agent needs and the merged assessment", async () => {
    edit();
    verdict([{ unit: "app/other.ts#save", level: "MEDIUM", why: "w", check: "c" }]);
    const rows = JSON.parse((await cli(["review", "--json"])).out) as { id: string; level: string; ai: { why: string } | null; notes: string[] }[];
    const save = rows.find((x) => x.id === "app/other.ts#save")!;
    expect(save).toMatchObject({ level: "MEDIUM", ai: { why: "w" } });
    expect(rows.find((x) => x.id === "billing/pay.ts#pay")!.notes).toContain("not assessed by AI");
  });

  it("--require-verdict fails without a verdict, on unassessed risky code, and passes once covered", async () => {
    edit();
    const none = await cli(["review", "--require-verdict", "--check"]);
    expect(none.code).toBe(3);
    expect(none.err).toContain("verdict.json");
    expect(none.err).toContain("billing/pay.ts#pay"); // the ids to write, so a hook-blocked agent needs no skill
    expect(none.err).toContain('"level":"LOW|MEDIUM|HIGH"');
    verdict([{ unit: "app/other.ts#save", level: "LOW", why: "trivial", check: "" }]);
    const partial = await cli(["review", "--require-verdict", "--check"]);
    expect(partial.code).toBe(3);
    expect(partial.err).toContain("not assessed by AI: pay");
    verdict([
      { unit: "app/other.ts#save", level: "LOW", why: "trivial", check: "" },
      { unit: "billing/pay.ts#pay", level: "HIGH", why: "charges cards", check: "idempotency" },
    ]);
    expect((await cli(["review", "--require-verdict", "--check"])).code).toBe(0);
    expect((await cli(["review", "--require-verdict"])).code).toBe(2); // a rule without --check would look like a passing gate
  });

  it("--require-verdict has nothing to demand when nothing changed", async () => {
    expect((await cli(["review", "--require-verdict", "--check"])).code).toBe(0);
  });

  it("a verdict written before the code changed again is stale, not trusted", async () => {
    edit();
    verdict([{ unit: "billing/pay.ts#pay", level: "LOW", why: "ok", check: "" }]);
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(repo, "billing/pay.ts"), later, later);
    const r = await cli(["review"]);
    expect(r.out).toContain("AI verdict stale");
    expect(r.out).not.toContain("AI: ok");
  });

  it("warns about unknown ids and ignores a broken file instead of crashing", async () => {
    edit();
    verdict([{ unit: "nope.ts#x", level: "HIGH", why: "w", check: "" }]);
    expect((await cli(["review"])).err).toContain("nope.ts#x");
    put(repo, ".tracedeck/verdict.json", "{broken");
    const r = await cli(["review"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("ignoring verdict.json");
  });
});
