# TraceDeck

**Understand any codebase faster without touching source files.**

TraceDeck indexes your TypeScript, JavaScript, Python, and SQL codebases into an interactive call graph, surfaces criticality and side-effect signals, and pairs with your existing AI coding assistant (Claude Code, Codex, Antigravity, Cursor, or VS Code Chat) — **with zero API keys required**.

All explanations are stored as structured JSON cards inside `.tracedeck/` in your workspace, never as comments or edits inside your source files.

---

## Features

- **Zero-API-key, bring-your-own-AI**: prompts go to your own tool (`claude`, `codex`, `antigravity`, `cursor`, `vscode-chat`, `terminal`, or `clipboard`). The agent writes a JSON card to `.tracedeck/inbox/` and TraceDeck ingests it. Prompts over 6,000 characters are saved under `.tracedeck/prompts/`.
- **Hover & CodeLens**: one-line summary, caller/callee counts, criticality, side-effect pills and gotchas on every function.
- **One tree**: Files, Hotspots, Effects, Needs attention and Recent lenses, live search (`effect:db|net|fs|pay|sh`, `path:`), and coverage under the title.
- **Inspector**: a dock in the Secondary Side Bar (VS Code 1.106+) that follows your cursor, and an editor tab. Both show a one-sentence risk summary, the Flow trace, and a Brief (summary, gotchas, inputs, outputs and effects) with an Ask box.
- **Call Graph panel** in the bottom Panel: callers and callees of the current function, riskiest first.
- **Cards checked against the code**: if a card says "calls X" or "called by X" and the call graph disagrees, the Brief shows "Not backed by the call graph".
- **Explain a whole folder**: the sparkle on a folder covers every function and subfolder in one prompt.
- **Stays current**: branch switches, pulls and rebases re-index automatically; unchanged files are not re-parsed.
- **Blast radius** and a **Day 1 tour** (entry points, hubs, risky code).

### Review an agent's (or a teammate's) changes

`TraceDeck: Review uncommitted changes` ranks changed functions by risk and reach, and tags each with:

- **untested**: no test reaches it (name-based, so treat it as a hint, not coverage).
- **N commits in 90d by M authors**: how busy its file has been.
- **why**: subjects of the last commits that touched its lines (top 8).
- **✓ reviewed**: set with `Mark all changed functions as reviewed`; clears itself when that function's body changes.

`Review uncommitted changes within a folder` flags every changed function outside the folder the work was meant to touch.

### Let the AI decide what is critical

A static score cannot see that a one-line rounding change touches money. So the AI judges, and TraceDeck supplies the evidence and the queue.

1. **`TraceDeck: Review with AI`** (uncommitted changes, or this branch since `main`) sends your agent the review instructions. With the skill installed, any agent can also do it on its own after a task.
2. The agent reads the diff plus TraceDeck's facts (`review --json`: risk, effects, reach, tests) and writes `.tracedeck/verdict.json`: per function a level, a one-line **why**, and what a human should **check**.
3. A notification opens **the review queue**: ordered by the AI's level, with its reasons under each function. Every disagreement is labelled (`AI raised from LOW`, `AI downgraded from HIGH`), anything the AI skipped says `not assessed by AI`, and a verdict goes `stale` once the file changes again. A `why` is required on every item, so the AI cannot quietly wave something through.

Make it a gate with `review --check --require-verdict [--base main]`: exit 3 while a MEDIUM or HIGH changed function is unassessed. **`TraceDeck: Install review hook`** writes this for you (merging into any existing `.claude/settings.json`, never overwriting a file it cannot parse). As a Claude Code Stop hook it keeps the agent working until the judgment is written; the `jq` part lets it stop on the second attempt so it can never loop:

```json
{ "hooks": { "Stop": [{ "hooks": [{ "type": "command",
  "command": "jq -e '.stop_hook_active' >/dev/null && exit 0; [ -x .tracedeck/bin/tracedeck ] || exit 0; .tracedeck/bin/tracedeck review --check --require-verdict --base main 1>&2 || exit 2" }] }] } }
```

### Let your agent use it (CLI)

Once the extension has indexed a project, `.tracedeck/bin/tracedeck` is there for any agent with a shell. **Set up AI skill** teaches the agent to use it (projects that already have the skill are refreshed automatically).

```bash
.tracedeck/bin/tracedeck blast chargeCustomer          # what breaks if this changes (--json for scripts)
.tracedeck/bin/tracedeck review                        # uncommitted changes, riskiest first
.tracedeck/bin/tracedeck review --check --scope src/billing --forbid any --max-risk medium
```

`--check` exits 3 and prints each violation: a change outside the scope folder, a changed function that gained a database, network, filesystem, payment, auth or exec effect versus HEAD, or a risk above the level you set. Run it as the last step of an agent task, in a git hook, or in CI. In a git worktree (subagents) use `"$(git rev-parse --git-common-dir)/../.tracedeck/bin/tracedeck"`; it indexes the checkout you run it from.

## Limits

- The call graph is name-based: a call to `save` links to every function named `save`.
- Git history is per file and covers 90 days.
- Git worktrees are not watched for branch changes.
- `--forbid` compares a function with its HEAD version by id, so a renamed or moved function counts as new. The CLI uses the same name-based call graph and regex effect detection as the editor, so treat a violation as a prompt to look, not proof.
- The Windows launcher and path handling are covered by unit tests, not yet by a run on a real Windows machine.

## Getting Started

1. Open a workspace containing TypeScript, JavaScript, Python, or SQL files.
2. Open the **TraceDeck** icon in the Activity Bar (or run `TraceDeck: Enable for this workspace`).
3. Click **Set up AI skill** (`tracedeck.installSkill`) so your AI assistant knows the `.tracedeck/inbox/` card schema.
4. Click **Ask AI** on any function CodeLens, tree item, or Inspector button to generate an explanation card.

## Supported Languages

- TypeScript / TSX (`.ts`, `.tsx`)
- JavaScript / JSX (`.js`, `.jsx`)
- Python (`.py`)
- SQL (`.sql`)

## Extension Settings

- `tracedeck.aiTarget`: which AI receives prompts (`auto`, `claude`, `codex`, `antigravity`, `cursor`, `vscode-chat`, `terminal`, `clipboard`).
- `tracedeck.followCursor`: let the dock follow the cursor.

## Main Commands

- `TraceDeck: Enable for this workspace`
- `TraceDeck: Show Inspector Dock` / `Show Call Graph Panel`
- `TraceDeck: Ask AI to explain this function`
- `TraceDeck: Ask AI to explain everything in this folder`
- `TraceDeck: Explain top hubs`
- `TraceDeck: Show what a change reaches`
- `TraceDeck: Review with AI` / `Show the AI review (critical first)`
- `TraceDeck: Review uncommitted changes` / `...within a folder` / `Mark all changed functions as reviewed`
- `TraceDeck: Generate Day 1 tour`
- `TraceDeck: Set up AI skill in this project`
- `TraceDeck: Select AI Target`

Keybindings (editor focus): search `Cmd/Ctrl+Alt+T`, inspect `+G`, blast radius `+R`, ask `+A`.
