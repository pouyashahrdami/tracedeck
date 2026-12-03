#!/bin/sh
# End-to-end check of the AI review flow in a real VS Code on a scratch git repo. Needs VS Code installed; set VSCODE_BIN to override.
set -e
cd "$(dirname "$0")/.."
BIN="${VSCODE_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}"
[ -x "$BIN" ] || { echo "VS Code not found at $BIN (set VSCODE_BIN)"; exit 1; }
EXT="$PWD/packages/vscode"
tmp=$(mktemp -d /tmp/tdrev.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
repo="$tmp/repo"; mkdir -p "$repo/src" && cd "$repo"
git init -q && git config user.email t@t.t && git config user.name t && git config commit.gpgsign false
printf 'export function applyDiscount(total: number, pct: number) { return total - total * pct; }\nexport function slug(s: string) { return s.toLowerCase(); }\nexport function checkout(t: number) { return applyDiscount(t, 0.1); }\n' > src/pay.ts
git add . && git commit -qm init
printf 'export function applyDiscount(total: number, pct: number) { return Math.round(total - total * pct); }\nexport function slug(s: string) { return s.toLowerCase().trim(); }\nexport function checkout(t: number) { return applyDiscount(t, 0.1); }\n' > src/pay.ts
SMOKE_OUT="$tmp/out.json" timeout 120 "$BIN" --user-data-dir "$tmp/ud" --extensions-dir "$tmp/ext" \
  --extensionDevelopmentPath="$EXT" --extensionTestsPath="$EXT/test/smoke/review.js" \
  --disable-extensions --disable-gpu "$repo" >/dev/null 2>&1 || true
cat "$tmp/out.json" 2>/dev/null || { echo "smoke-review: no result (did VS Code start?)"; exit 1; }
echo
grep -q '"ok": true' "$tmp/out.json"
