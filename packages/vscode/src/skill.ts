import { createHash } from "node:crypto";

export const SKILL_NAME = "tracedeck";
export const SKILL_DIRS = [".claude/skills/tracedeck", ".agents/skills/tracedeck"];

export const SKILL_MD = `---
name: tracedeck
description: Explain a function for the TraceDeck VS Code extension, and check what a change reaches. Use when a prompt mentions TraceDeck, asks you to write a card to .tracedeck/inbox/, or before you edit a function that may touch payments, auth, the database, the network or shell execution.
---

# TraceDeck

## Before editing risky code
Run \`.tracedeck/bin/tracedeck blast <function>\` (add \`--json\` for structured output). It lists everything that calls the function, the entry points it reaches, and the database, network, payment, auth or exec code on the path. \`<function>\` is a name, \`Class.method\`, or \`path#name\`; an ambiguous name prints the ids to choose from (exit 2).

## Finding your way in a big repo
Do not read directories to orient yourself. Ask the index (every command prints Markdown and takes \`--limit <n>\`):
- \`.tracedeck/bin/tracedeck map\`: areas and which areas call which, entry points, most important functions (PageRank over the call graph), high-risk functions, cycle and dead-code counts. Start here. \`map --focus <file|folder|function>\` ranks what matters around the code you are about to change.
- \`.tracedeck/bin/tracedeck find <text>\`: functions by name or path (camelCase, snake_case and partial words match), most-called first.
- \`.tracedeck/bin/tracedeck hubs\`, \`dead\`, \`cycles\`: the most connected functions, functions nothing calls, circular dependencies. Calls link by name, so treat \`dead\` as candidates, not proof.
- \`.tracedeck/bin/tracedeck flow <function>\` (add \`--up\` for callers) and \`path <from> <to>\`: the call tree below a function, and the shortest chain of calls between two.
- \`.tracedeck/bin/tracedeck tests\`: test files that reach your uncommitted changes. Run those first.

Vendored or generated folders drown real code: list them in a \`.tracedeckignore\` at the project root (one pattern per line, like \`.gitignore\`: \`vendor/\`, \`src/gen/**\`, \`*.pb.go\`).

## Checking your work against the goal
When you finish, run \`.tracedeck/bin/tracedeck review --check --scope <folder>\`, where \`<folder>\` is the folder the task was meant to touch. It ranks your uncommitted changes (new files included) by risk and exits 3, listing each violation, if any changed function is outside the folder: undo that edit or tell the user why it was needed. More rules, all enforced by \`--check\`:
- \`--forbid any\` (or a list such as \`network,exec\`): fail if a changed function gains a database, network, filesystem, payment, auth or exec effect it did not have at HEAD.
- \`--max-risk medium\`: fail if a changed function scores above that level.
Without \`--check\` it only lists. Add \`--base main\` (any ref) to judge everything this branch changed since it left \`main\`, committed work included, instead of only uncommitted edits; \`tests --base main\` does the same for tests.

## Subagents and git worktrees
\`.tracedeck/\` is git-ignored, so a worktree checkout does not have the launcher. Use the main checkout's: \`"$(git rev-parse --git-common-dir)/../.tracedeck/bin/tracedeck"\`. It still indexes the worktree you run it from, so you see your own edits. Parallel runs are safe. The launcher exists once the extension has indexed the project.

## Writing a card

TraceDeck shows explanations on hover and CodeLens without touching source files.
You supply the explanation as a JSON "card".

## Steps
1. Read the prompt: it names the unit id, gives the code and its callers and callees, and gives an output path under \`.tracedeck/inbox/\`.
2. Write ONE JSON object to exactly that path. Create folders if needed.
3. Do not edit any other file. Never add comments or docs to source files.

## Card schema (all keys required)
- summary: string, one line
- purpose: string, what the function does
- problemSolved: string, why it exists
- sideEffects: string[]
- relations: [{ unit: string, role: "calls" | "calledBy", note: string }]. Only use unit ids listed in the prompt.
- criticalityReason: string, what breaks or who is hurt if this is wrong
- gotchas: string[]
- confidence: number from 0 to 1
- inputs (optional): [{ name: string, source: string, note: string }] (where inputs are fed from)
- outputs (optional): { type: string, description: string } (what it returns/emits)
- effects (optional): string[] (short tags like "Reads FS", "Network", "Mutates State", "Pure")

Be concrete. Do not invent behavior that is not in the code shown.
`;

export const AGENT_POINTER_MARKER = "<!-- tracedeck -->";
export const AGENT_POINTER_SNIPPET = `${AGENT_POINTER_MARKER}
When asked to explain a function for TraceDeck, write one JSON card to the \`.tracedeck/inbox/\` path in the prompt (see \`.agents/skills/tracedeck/SKILL.md\`). Never edit source files.
<!-- /tracedeck -->`;

export const SETUP_PROMPT = `Set up the TraceDeck skill in this project.
Create the file .claude/skills/tracedeck/SKILL.md and a copy at .agents/skills/tracedeck/SKILL.md with exactly this content, then change nothing else:

${SKILL_MD}`;

/**
 * sha256 prefixes (CRLF and trailing whitespace normalized) of every released SKILL_MD under the `tracedeck` name before the current one (0.3.x, 0.4.x). The earlier CodeAtlas skills lived in another folder.
 * When you change SKILL_MD, add the previous text's hash here, or installed copies will never refresh.
 */
const SHIPPED_BEFORE = new Set(["3a4f168be4edb2da", "5ef36b3ebef23419"]);

export const skillHash = (text: string) => createHash("sha256").update(text.replace(/\r\n/g, "\n").trimEnd()).digest("hex").slice(0, 16);

/** What to write over an installed skill: only a file that is exactly an older shipped version, so a user's edits are never lost. */
export function upgradeSkill(existing: string): string | undefined {
  return SHIPPED_BEFORE.has(skillHash(existing)) ? SKILL_MD : undefined;
}
