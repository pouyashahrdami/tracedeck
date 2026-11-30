# Changelog

## 0.2.0

- **Blast radius**: "TraceDeck: Show blast radius" lists every function that can reach the one under the cursor, the entry points it affects, and database/network/payment/auth/exec code on the path. Also in the editor context menu.
- **Day 1 tour**: "TraceDeck: Generate Day 1 tour" produces a reading checklist (entry points, hubs, risky code, folders).
- **Search**: "TraceDeck: Search functions" quick-pick, also the status bar click target.
- **Keybindings**: search `Cmd/Ctrl+Alt+T`, inspect `+G`, blast radius `+R`, ask `+A` (editor focus).
- **First run**: sidebar welcome and a 5-step walkthrough.
- **Status bar** shows indexing, function count, or index errors.
- **Sidebar search** is keyboard-driven (Arrow keys, Enter, Escape) with visible focus outlines.
- New `exec` sensitive tag (child_process, subprocess, eval) and wider network/database/auth detection.
- Redefined functions get `~2`, `~3` id suffixes instead of colliding; existing cards stay valid.
- `cards.json` is parsed once until it changes on disk, which speeds up large repos.
- **Review changes**: "TraceDeck: Review uncommitted changes" ranks changed functions by risk, reach and sensitive tags.
- Search filters `effect:db|net|fs|pay|sh` and `path:`; inspector shortcuts Alt+Left/Right and `/`.
- **Ask AI for a whole file or folder**: "all functions in this file / this folder" in the sidebar, editor context menu and Explorer. Batches are capped at 12 functions per prompt; re-run for the next batch.
- Fonts: sidebar and Inspector follow your VS Code UI and editor fonts and scale with window zoom.
- Internal: command registration and inspector rendering moved out of the two largest files.
- New setting `tracedeck.followCursor`; internal commands hidden from the palette.

## 0.1.2

Hardening release.

- Security: hover cards no longer trust `command:` links from AI-written text; only `tracedeck.inspect` is allowed.
- Secrets: key-like strings (AWS/OpenAI/GitHub/Slack tokens, private keys, `apiKey = "..."` values) are redacted from function bodies before they reach prompts.
- Fix: React `.tsx` files now use the TSX grammar, so components and handlers are indexed.
- Fix: a failed grammar load or an unparsable file no longer leaves the index silently empty; failures are logged to the new "TraceDeck" output channel with one summary warning.
- Fix: a corrupt `cards.json` is backed up as `cards.json.bad` instead of breaking CodeLens, hover and the sidebar; writes are atomic.
- Fix: overlapping re-indexes can no longer overwrite newer results, and saves are debounced.
- Indexing: warns when the 2000-file cap is hit, skips files over 500 KB, `*.d.ts` and `*.min.js`, ignores `.next`, `coverage`, `target`, `vendor`, and indexes `.cjs`, `.mts` and `.cts`.
- The AI router now says when the preferred target failed to open before falling back.
- CI: Node 22, npm cache, tag-vs-version check on release, pinned `vsce`.

## 0.1.1

- Use absolute GitHub raw image URLs in Marketplace README so screenshots render cleanly on the VS Code Marketplace page.

## 0.1.0

- Initial release of **TraceDeck** for VS Code.
- Multi-language tree-sitter & static indexer for TypeScript, JavaScript, Python, and SQL.
- Zero-API-key BYO-Agent workflow (Claude Code, Codex, Antigravity, Cursor, VS Code Chat, Terminal, Clipboard) writing JSON cards under `.tracedeck/` without modifying source files.
- Inline **CodeLens** and **Hover** cards with summary, purpose, criticality, side effects, and gotchas.
- **Left Sidebar HUD & Explorer**: live unit search, `Start | Effects | Recent` tabs, folder context strip, and coverage tree.
- **Right Inspector Workbench**: interactive pan/zoom SVG call-graph (`Unit` and `File` modes), collapsible `Flow` trace tree with `Effects & Warnings` filter, `Copy MD`, and smart follow-up prompt chips.
