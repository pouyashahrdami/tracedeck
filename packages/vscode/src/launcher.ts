/** Text of the two launchers the extension writes into `.tracedeck/bin/`: a POSIX sh script and a Windows .cmd. */
export interface LauncherInput {
  /** Workspace folder the editor indexes; the CLI uses it for callers inside that folder. */
  root: string;
  /** Absolute path of the bundled dist/cli.js. */
  cli: string;
  /** The editor's own executable: runs the CLI as plain node (ELECTRON_RUN_AS_NODE) when `node` is not on PATH. */
  nodeExe: string;
}

const sq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`; // POSIX single quotes: $ and backticks stay literal
const cmdVar = (v: string) => v.replace(/%/g, "%%").replace(/"/g, ""); // " cannot appear in a Windows path

export function launcherScripts({ root, cli, nodeExe }: LauncherInput): { sh: string; cmd: string } {
  const sh = [
    "#!/bin/sh",
    `export TRACEDECK_ROOT=${sq(root)}`,
    `if command -v node >/dev/null 2>&1; then exec node ${sq(cli)} "$@"; fi`,
    `ELECTRON_RUN_AS_NODE=1 exec ${sq(nodeExe)} ${sq(cli)} "$@"`,
    "",
  ].join("\n");
  const cmd = [
    "@echo off",
    "setlocal",
    `set "TRACEDECK_ROOT=${cmdVar(root)}"`,
    "where node >nul 2>nul",
    `if errorlevel 1 (set "ELECTRON_RUN_AS_NODE=1" & "${cmdVar(nodeExe)}" "${cmdVar(cli)}" %*) else (node "${cmdVar(cli)}" %*)`,
    "endlocal & exit /b %errorlevel%",
    "",
  ].join("\r\n");
  return { sh, cmd };
}
