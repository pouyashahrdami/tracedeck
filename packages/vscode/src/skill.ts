export const SKILL_NAME = "tracedeck";

export const SKILL_MD = `---
name: tracedeck
description: Explain a function for the TraceDeck VS Code extension, and check what a change reaches. Use when a prompt mentions TraceDeck, asks you to write a card to .tracedeck/inbox/, or before you edit a function that may touch payments, auth, the database, the network or shell execution.
---

# TraceDeck

## Before editing risky code
Run \`.tracedeck/bin/tracedeck blast <function>\` (add \`--json\` for structured output). It lists everything that calls the function, the entry points it reaches, and the database, network, payment, auth or exec code on the path. \`<function>\` is a name, \`Class.method\`, or \`path#name\`; an ambiguous name prints the ids to choose from. After your edits, \`.tracedeck/bin/tracedeck review\` ranks your uncommitted changes by risk. The launcher exists once the extension has indexed the project.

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
