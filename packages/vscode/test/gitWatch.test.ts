import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveGitDir, watchGit } from "../src/gitWatch.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let dir: string;
let stop: (() => void) | undefined;
afterEach(() => { stop?.(); rmSync(dir, { recursive: true, force: true }); });
const setup = () => { dir = mkdtempSync(path.join(tmpdir(), "gitwatch-")); };

describe("watchGit", () => {
  it("fires once for a burst of HEAD and index changes (a checkout)", async () => {
    setup();
    let calls = 0;
    stop = watchGit(dir, () => calls++, 50);
    await wait(200); // a fresh FSEvents watch on macOS can miss changes made in its first moments
    writeFileSync(path.join(dir, "HEAD.lock"), "ref: refs/heads/b\n");
    renameSync(path.join(dir, "HEAD.lock"), path.join(dir, "HEAD"));
    writeFileSync(path.join(dir, "index"), "x");
    // macOS delivers fs.watch events late right after the watcher starts, so wait for the first call instead of a fixed time
    for (let i = 0; i < 40 && calls === 0; i++) await wait(50);
    await wait(300); // then long enough for a second, wrongly separate call to show up
    expect(calls).toBe(1);
  });

  it("ignores unrelated files in the git dir", async () => {
    setup();
    let calls = 0;
    stop = watchGit(dir, () => calls++, 50);
    writeFileSync(path.join(dir, "FETCH_HEAD"), "x");
    writeFileSync(path.join(dir, "COMMIT_EDITMSG"), "x");
    await wait(300);
    expect(calls).toBe(0);
  });

  it("stops firing after it is disposed", async () => {
    setup();
    let calls = 0;
    watchGit(dir, () => calls++, 50)();
    writeFileSync(path.join(dir, "HEAD"), "x");
    await wait(300);
    expect(calls).toBe(0);
  });

  it("resolveGitDir resolves both standard .git directories and worktree gitdir files", () => {
    setup();
    const normal = path.join(dir, "normal");
    mkdirSync(path.join(normal, ".git"), { recursive: true });
    expect(resolveGitDir(normal)).toBe(path.join(normal, ".git"));

    const target = path.join(dir, "real-git");
    mkdirSync(target, { recursive: true });
    const wt = path.join(dir, "worktree");
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(wt, ".git"), "gitdir: ../real-git\n");
    expect(resolveGitDir(wt)).toBe(target);
  });
});
