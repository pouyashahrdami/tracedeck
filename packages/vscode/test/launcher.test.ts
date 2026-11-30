import { afterAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { launcherScripts } from "../src/launcher.js";

const posix = process.platform === "win32" ? describe.skip : describe;

posix("sh launcher", () => {
  // A path with a space, a quote and shell metacharacters must reach the CLI untouched.
  const dir = mkdtempSync(path.join(tmpdir(), "td l'auncher $(x) "));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(dir, "cli.js");
  writeFileSync(cli, "console.log(JSON.stringify({ root: process.env.TRACEDECK_ROOT, electron: process.env.ELECTRON_RUN_AS_NODE ?? null, args: process.argv.slice(2) }))");
  const launcher = path.join(dir, "tracedeck");
  const root = path.join(dir, "work`space$HOME");
  writeFileSync(launcher, launcherScripts({ root, cli, nodeExe: process.execPath }).sh);
  chmodSync(launcher, 0o755);
  const exec = (env: NodeJS.ProcessEnv) => JSON.parse(execFileSync("/bin/sh", [launcher, "blast", "a b"], { env, encoding: "utf8" }));

  it("passes the root and arguments through, quoting-safe, using node from PATH", () => {
    const out = exec({ PATH: path.dirname(process.execPath) });
    expect(out).toEqual({ root, electron: null, args: ["blast", "a b"] });
  });

  it("falls back to the editor binary as plain node when node is not on PATH", () => {
    const out = exec({ PATH: "/nonexistent" });
    expect(out).toEqual({ root, electron: "1", args: ["blast", "a b"] });
  });
});

describe("cmd launcher", () => {
  const { cmd } = launcherScripts({ root: "C:\\Users\\me\\100%\\proj", cli: "C:\\ext\\dist\\cli.js", nodeExe: "C:\\VS Code\\Code.exe" });
  it("is CRLF, sets the root, and has the same fallback", () => {
    expect(cmd).toContain("\r\n");
    expect(cmd).toMatch(/setlocal[\s\S]*endlocal & exit \/b %errorlevel%/); // env vars must not leak into the caller's session
    expect(cmd).toContain('set "TRACEDECK_ROOT=C:\\Users\\me\\100%%\\proj"');
    expect(cmd).toContain('"C:\\VS Code\\Code.exe" "C:\\ext\\dist\\cli.js" %*');
    expect(cmd).toContain('node "C:\\ext\\dist\\cli.js" %*');
  });
});
