#!/bin/sh
# Shows the AI review in a real VS Code on a scratch repo and saves window screenshots to $1 (default ./visual-out).
# Needs VS Code, and macOS Screen Recording permission for the terminal. Set VSCODE_BIN to override.
set -e
cd "$(dirname "$0")/.."
OUT="${1:-$PWD/visual-out}"; mkdir -p "$OUT"
BIN="${VSCODE_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}"
EXT="$PWD/packages/vscode"
tmp=$(mktemp -d /tmp/tdvis.XXXXXX); mkdir "$tmp/m"
trap 'touch "$tmp/m/done"; sleep 2; rm -rf "$tmp"' EXIT
repo="$tmp/billing-app"; mkdir -p "$repo/src" && cd "$repo"
git init -q && git config user.email t@t.t && git config user.name t && git config commit.gpgsign false
printf 'export function applyDiscount(totalCents: number, pct: number): number {\n  return totalCents - totalCents * (pct / 100);\n}\n' > src/pay.ts
printf 'export function slug(text: string): string {\n  return text.toLowerCase();\n}\n' > src/util.ts
git add . && git commit -qm init
printf 'export function applyDiscount(totalCents: number, pct: number): number {\n  return Math.round(totalCents - totalCents * (pct / 100));\n}\n' > src/pay.ts
printf 'export function slug(text: string): string {\n  return text.toLowerCase().trim();\n}\n' > src/util.ts
cat > "$tmp/winid.swift" <<'SW'
import Cocoa
let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
for w in l { if (w[kCGWindowName as String] as? String ?? "").contains("billing-app") { print(w[kCGWindowNumber as String] as? Int ?? 0); break } }
SW
swiftc -O "$tmp/winid.swift" -o "$tmp/winid" 2>/dev/null
mkdir -p "$tmp/ud/User" && printf '{"chat.disableAIFeatures":true,"workbench.startupEditor":"none","workbench.welcomePage.walkthroughs.openOnInstall":false,"update.mode":"none","telemetry.telemetryLevel":"off","security.workspace.trust.enabled":false,"workbench.tips.enabled":false}' > "$tmp/ud/User/settings.json"
VISUAL_DIR="$tmp/m" SMOKE_OUT="$tmp/out.json" "$BIN" --user-data-dir "$tmp/ud" --extensions-dir "$tmp/ext" \
  --extensionDevelopmentPath="$EXT" --extensionTestsPath="$EXT/test/smoke/visual.js" \
  --disable-extensions --disable-gpu "$repo" >/dev/null 2>&1 &
shot() { id=$("$tmp/winid"); [ -n "$id" ] && [ "$id" != 0 ] || { echo "visual: no VS Code window found (Screen Recording permission?)"; exit 1; }; screencapture -x -o -l "$id" "$OUT/$1.png"; echo "saved $OUT/$1.png"; }
wait_for() { n=0; while [ ! -e "$tmp/m/$1" ]; do sleep 0.5; n=$((n+1)); [ $n -lt 120 ] || { echo "visual: timed out waiting for $1"; exit 1; }; done; }
wait_for toast; shot 1-toast
touch "$tmp/m/go2"; wait_for review; shot 2-review
