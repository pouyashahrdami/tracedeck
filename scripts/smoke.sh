#!/bin/sh
# Loads the built extension in a real VS Code and checks it activates. Needs VS Code installed; set VSCODE_BIN to override.
set -e
cd "$(dirname "$0")/.."
BIN="${VSCODE_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}"
[ -x "$BIN" ] || { echo "VS Code not found at $BIN (set VSCODE_BIN)"; exit 1; }
tmp=$(mktemp -d /tmp/tdsmoke.XXXXXX) # short path: VS Code's IPC socket path has a ~100 char limit
trap 'rm -rf "$tmp"' EXIT
SMOKE_OUT="$tmp/out.json" timeout 120 "$BIN" --user-data-dir "$tmp/ud" --extensions-dir "$tmp/ext" \
  --extensionDevelopmentPath="$PWD/packages/vscode" --extensionTestsPath="$PWD/packages/vscode/test/smoke/run.js" \
  --disable-extensions --disable-gpu "$PWD" >/dev/null 2>&1 || true
cat "$tmp/out.json" 2>/dev/null || { echo "smoke: no result (did VS Code start?)"; exit 1; }
echo
grep -q '"ok":true' "$tmp/out.json"
