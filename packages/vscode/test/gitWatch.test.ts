import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { watchGit } from "../src/gitWatch.ts";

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
    writeFileSync(path.join(dir, "HEAD.lock"), "ref: refs/heads/b\n");
    renameSync(path.join(dir, "HEAD.lock"), path.join(dir, "HEAD"));
    writeFileSync(path.join(dir, "index"), "x");
    await wait(300);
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
});
