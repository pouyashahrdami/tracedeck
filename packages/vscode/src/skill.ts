import { createHash } from "node:crypto";

export const SKILL_NAME = "tracedeck";
export const SKILL_DIRS = [".claude/skills/tracedeck", ".agents/skills/tracedeck"];

/** How the agent decides which changed functions need a human. Part of the skill, and repeated in the extension's "Review with AI" prompt. */
export const VERDICT_GUIDE = `## Deciding what a human must review
You are the judge of what is critical; the index only supplies evidence. Use this after you change code, and when asked to review a branch or PR.
1. Facts: \`.tracedeck/bin/tracedeck review --json\` (add \`--base main\` for a whole branch). Each changed function has an \`id\`, a static \`level\` and \`reasons\`, \`effects\`, how far it \`reaches\`, and \`tests\`. Run \`blast <id>\` for any you are unsure about.
2. Read the diff of each MEDIUM or HIGH function, and skim the LOW ones. Decide by one test: what breaks, or who is hurt, if this change is wrong? The score misses real risk and flags harmless churn. Critical: a changed permission, auth or validation rule; money, rounding, units or currency; data written, migrated or deleted; a changed return shape, default or error behaviour that callers rely on; concurrency, retries, idempotency; secrets; a new network, exec or filesystem effect. Usually safe: renames, formatting, comments, logging, pure helpers whose callers still hold.
3. Write \`.tracedeck/verdict.json\` (overwrite it; it is git-ignored):
\`\`\`json
{ "base": "main", "items": [
  { "unit": "src/pay.ts#applyDiscount", "level": "HIGH", "why": "Changes rounding of totals; every checkout calls it", "check": "Confirm cents vs dollars at line 42; no test covers a negative discount", "confidence": 0.8 }
] }
\`\`\`
Rules: \`unit\` is an \`id\` from the JSON, exactly. \`level\` is LOW, MEDIUM or HIGH. \`why\` is required on every item, including LOW: one line. \`check\` is what the human should verify, or empty. Assess every function the JSON lists at MEDIUM or HIGH. You may rate a function above or below its static level, but a downgrade shows up labelled for the human, so only do it when you read the code and are sure; if you could not tell, say so in \`why\` and keep MEDIUM or higher. Do not hide uncertainty.
4. Check it: \`.tracedeck/bin/tracedeck review --check --require-verdict\` (add \`--base\` as above) exits 3 and names every MEDIUM or HIGH function you skipped. A verdict goes stale when you edit a file afterwards, so write it last.
5. End your final message with **Needs human review**: the HIGH items and any MEDIUM you are unsure about, each with its \`check\`. Do not list the rest.`;

export const SKILL_MD = `---
name: tracedeck
description: Explain a function for the TraceDeck VS Code extension, and check what a change reaches. Use when a prompt mentions TraceDeck, asks you to write a card to .tracedeck/inbox/, before you edit a function that may touch payments, auth, the database, the network or shell execution, or when asked to review a change or PR and say which parts need a human.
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

${VERDICT_GUIDE}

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
const SHIPPED_BEFORE = new Set(["3a4f168be4edb2da", "5ef36b3ebef23419", "e6b913c8c04ebeba"]);

export const skillHash = (text: string) => createHash("sha256").update(text.replace(/\r\n/g, "\n").trimEnd()).digest("hex").slice(0, 16);

/** What to write over an installed skill: only a file that is exactly an older shipped version, so a user's edits are never lost. */
export function upgradeSkill(existing: string): string | undefined {
  return SHIPPED_BEFORE.has(skillHash(existing)) ? SKILL_MD : undefined;
}
