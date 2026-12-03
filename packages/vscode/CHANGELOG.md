# Changelog

## 0.6.0

**AI decides what is critical.**
- `TraceDeck: Review with AI` and a skill section that has the agent judge each changed function and write `.tracedeck/verdict.json` (level, why, check). The review queue orders by the AI's level, labels raised and downgraded items, and marks anything not assessed or stale.
- CLI: `review --json` (ids, level, reasons, effects, reach, tests) and `review --check --require-verdict`, usable as a Stop hook.
- `TraceDeck: Install review hook` writes that Stop hook into `.claude/settings.json` (merges, idempotent, never overwrites a file it cannot parse).

## 0.5.0

Built for big repos. Stress-tested on `microsoft/vscode` (22k files, 134k functions).

- **Index cache works at any size.** It was one JSON document, which fails past ~500 MB of text (`Invalid string length`), so a very large repo re-indexed from scratch on every start (39 s). It is now one line per file with each file's imports stored once: 853 MB became 280 MB and a warm start takes 2 s. Old caches rebuild once.
- **Parallel first index.** Files are parsed on up to 4 worker threads when 150 or more changed (a first index, a big checkout). The 22k-file VS Code repo: 31 s to 10 s, in the editor and the CLI, with the same results. If a worker fails, parsing falls back to the main thread.
- **Saving a file no longer rewrites the cache.** It is written 20 s after the last save and when the window closes.
- **Progress.** The status bar shows indexing percent. `tracedeck.maxFiles` (default 10,000) replaces the hard cap.
- **`.tracedeckignore`.** Gitignore-style list at the project root (`vendor/`, `src/gen/**`, `*.pb.go`) for code that should not be indexed. Applies in the editor and the CLI; editing the file re-indexes.
- **Fewer false callers.** A bare call like `items.push(x)` no longer links to a project function named `push`, and a name defined in more than 12 places (`dispose`, `createInstance`) is no longer guessed across folders. Same-file, imported and same-folder matches are unchanged (Go and Java same-package calls still resolve). One VS Code `dispose` had 3,000 false callers.
- **Cycle detection no longer overflows the stack** on a deep call graph (`Maximum call stack size exceeded`).
- **Importance ranking.** `map` and `hubs` rank by PageRank over the call graph (what important code calls) instead of raw caller counts, the approach coding-agent repo maps use. On VS Code the top results went from `isArray` and `substring` to `localize` and `toDisposable`. More built-in method names (`substring`, `stringify`, `max`, ...) are no longer linked to same-named project functions.
- **Entry points** skip constructors and test files.
- **Agent CLI, orientation.** `tracedeck map` (areas and who calls whom, entry points, most important functions, high-risk code, cycle and dead-code counts), `find <text>`, `hubs`, `dead`, `cycles`, `flow <fn> [--up]`, `path <from> <to>`, and `tests` (test files that reach your uncommitted changes). `--limit <n>` caps lists. `map --focus <file|folder|function>` ranks what matters around the code you are about to change. The installed skill teaches agents to start with `map`.
- **Review a whole branch.** `review --base main` (and `tests --base main`) compare with where the branch left `main`, so committed work counts, and `--forbid` judges new effects against that base.
- **Editor.** "TraceDeck: Codebase insights" (map, hubs, dead code, cycles) and two new tree views: Entry points and Unused (candidates). The extension now activates on Go, Rust and Java files.
- **Tests.** `npm run smoke` loads the built extension in a real VS Code and checks it activates.

## 0.4.2

- **Fix `spec.startsWith is not a function`.** Calls named like `Object.prototype` members (`toString`, `constructor`, `valueOf`) in files with imports crashed indexing. Import lookup now only matches real imports.

## 0.4.1

- **Ask AI no longer types into an idle shell.** When the target is a terminal (a tab named after the AI, or "Active Terminal"), TraceDeck now checks that an AI program is actually running under that shell before typing. Otherwise it copies the prompt and warns. Before, a terminal that had dropped back to a bare zsh prompt received the whole prompt, and a multi-line prompt would have run line by line as commands.
- **One line only.** When it does type into a terminal it sends a single-line pointer to the prompt saved under `.tracedeck/prompts/`, never the multi-line prompt itself.
- **Limits.** The check uses `ps`, so on Windows TraceDeck always falls back to the clipboard for terminals. The generic "Active Terminal" target accepts any running program, not only AI tools.

## 0.4.0

- **Agent CLI.** `.tracedeck/bin/tracedeck blast <function>` and `... review` give any agent with a shell (Claude Code, Codex, Cursor, subagents) the call graph, blast radius and risk-ranked change review, with no server and no memory while idle. Output is Markdown, or `--json` for `blast`. The extension writes the launcher (`tracedeck` for sh, `tracedeck.cmd` for Windows) on every index; it uses `node` from PATH, or the editor's own binary when there is none.
- **Shared index.** The index is cached in `.tracedeck/units.json` (atomic writes, keyed by extension version). The editor starts warm from it and the CLI reuses it, re-parsing only files that changed.
- **Goal checks.** `review --check` exits 3 and lists each violation: `--scope <folder>` (changes outside the folder the task was meant to touch), `--forbid any|network,exec,...` (a changed function gained an effect it did not have at HEAD, or a new function has one), `--max-risk low|medium|high`. Untracked files are reviewed too. Use it as a final step in an agent task, a git hook or CI.
- **Subagents and worktrees.** A caller outside the workspace (a subagent in a git worktree) indexes its own checkout; parallel runs are safe. The skill documents the worktree launcher path.
- **Skill upgrades itself.** Installed `.claude/skills/tracedeck/SKILL.md` and `.agents/skills/tracedeck/SKILL.md` are refreshed when this version carries a newer one (a `tracedeck-skill:N` marker; files that are not TraceDeck's, or newer, are left alone).
- **Windows.** Unit paths always use `/` (they used `\` on Windows, which broke matching against git output), and the launcher has a `.cmd` twin. Cards written on Windows before 0.4.0 are keyed by the old paths and will show as missing; re-run Ask AI to regenerate them.

## 0.3.3

- **Blast radius lives in the Inspector.** The Brief (dock and editor Inspector) has a "Reaches" section listing the entry points and the database, network, payment, auth or exec code a change can reach, as clickable names. The "Show what a change reaches" command now opens it instead of a Markdown file.
- **Honest counts.** The call graph links by name, so a name like `get` inflates reach. The risk sentence and review list now say how many callers are certain and how many go through names shared with other functions.

## 0.3.2

- **Big codebases.** Building the call graph was quadratic for common names (16k functions: 28 s to 51 ms). Per-function risk signals are cached (reviewing 300 changed files: 2.4 s to 87 ms). Indexing yields to VS Code every 16 files so a cold index no longer freezes the window. File discovery is async and the file limit is 10,000 (was 2,000).
- **Panels keep their state.** The Inspector dock and Call Graph panel no longer reload on every refresh, so scroll position, open sections and a half-typed question survive. Layout fits any width you drag the panel to; VS Code itself remembers the size.

## 0.3.1

- **Large files are indexed.** Files up to 3 MB are now parsed (the old limit was 500 KB, which silently skipped files of about 15k lines or more). Anything still skipped is now reported in a warning, not only in the log.

## 0.3.0

Rolls up 0.2.1 to 0.2.3 into the first public release since 0.1.x: folder-tree explain, branch-aware re-index, the graph only in the bottom Panel, cards checked against the call graph, and change review with marks, scope check, history and "why" (details below). README rewritten; the old screenshots were removed because they showed the previous UI.

## 0.2.3

Review an agent's branch:

- **Review marks.** "Mark all changed functions as reviewed" saves a mark per function. The review list shows `✓ reviewed` and "N of M reviewed"; the mark clears itself when that function is edited again.
- **Scope check.** "Review uncommitted changes within a folder" asks which folder the work was meant to touch and flags every changed function outside it.
- **Reasons next to the score.** Each changed function shows how many commits and authors touched its file in the last 90 days (one `git log` call for the whole repo).
- **Why.** The eight riskiest changed functions list the subjects of the last commits that touched their lines.

## 0.2.2

- **The call graph is now only in the bottom Panel.** The editor Inspector (opened by clicking a function) no longer has the Unit/File graph or tabs; it shows the risk summary, the Flow trace and the Brief.
- **Cards are checked against the code.** If a card says a function "calls X" or is "called by X" and the call graph does not agree, the Brief shows "Not backed by the call graph" with the names, so a confident-sounding AI mistake is visible.
- **Review changes tags untested code.** In the "Review these first" list, a changed function that no test calls (directly or through other functions) is tagged `untested`.

## 0.2.1

- **Explain a whole folder in one go**: the sparkle button on a folder now covers every function inside it, including subfolders, then writes a folder card for each subfolder bottom-up. One prompt (saved to `.tracedeck/prompts/` when long); paste it into your AI and press Enter. Covers the 200 most-called functions per run; run again for the rest. "Summarize this folder" moved to the right-click menu.
- **Branch switches refresh the index**: TraceDeck watches `.git/HEAD` and the git index, so a checkout, pull or rebase re-indexes without needing a save. Unchanged files are no longer re-parsed, which makes every re-index much faster on big repos. (Git worktrees are not watched.)
- The Inspector dock has no Graph tab; the call graph lives in the bottom Panel.

## 0.2.0

- **Large prompts** no longer hit paste limits: past 6,000 characters the full prompt is saved under `.tracedeck/prompts/` and your AI gets a one-line instruction to read it.
- **Inspector dock** in the Secondary Side Bar: follows your cursor with a Brief (risk sentence, summary, gotchas, one action) and a Flow trace, plus an Ask box. The editor-area Inspector is still available ("Open in editor"). Requires VS Code 1.106 or newer.
- **Editor Inspector redesigned** to match: a slim toolbar (Back, Forward, Unit/File/Flow), a one-sentence risk summary, the graph with each function drawn once and the riskiest neighbours first, and a right rail with Brief, Inputs, Outputs and effects, and an Ask box. Removed: 2-hop view, zoom buttons and the follow-up chips.
- **Call Graph panel** in the bottom Panel: a wide left-to-right graph of callers and callees for the dock's current function, riskiest neighbours first, each function drawn once, with "+N more" to expand. Click a node to open it.
- **One tree** replaces the sidebar HUD and Explorer. A lens switcher shows Files, Hotspots, Effects, Needs attention, or Recent; coverage is shown under the title; clicking a function reveals it and updates the dock.
- **Search** is now a live picker that understands `effect:db|net|fs|pay|sh` and `path:`.
- **Blast radius**: "TraceDeck: Show blast radius" lists every function that can reach the one under the cursor, the entry points it affects, and database/network/payment/auth/exec code on the path. Also in the editor context menu.
- **Day 1 tour**: "TraceDeck: Generate Day 1 tour" produces a reading checklist (entry points, hubs, risky code, folders).
- **Keybindings**: search `Cmd/Ctrl+Alt+T`, inspect `+G`, blast radius `+R`, ask `+A` (editor focus).
- **First run**: sidebar welcome and a 5-step walkthrough.
- **Status bar** shows indexing, function count, or index errors.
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
