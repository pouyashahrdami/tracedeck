export const SKILL_NAME = "codeatlas";

export const SKILL_MD = `---
name: codeatlas
description: Explain a function for the CodeAtlas VS Code extension. Use when a prompt mentions CodeAtlas or asks you to write a card to .codeatlas/inbox/.
---

# CodeAtlas card writer

CodeAtlas shows explanations on hover and CodeLens without touching source files.
You supply the explanation as a JSON "card".

## Steps
1. Read the prompt: it names the unit id, gives the code and its callers and callees, and gives an output path under \`.codeatlas/inbox/\`.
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

Be concrete. Do not invent behavior that is not in the code shown.
`;

export const SETUP_PROMPT = `Set up the CodeAtlas skill in this project.
Create the file .claude/skills/codeatlas/SKILL.md and a copy at .agents/skills/codeatlas/SKILL.md with exactly this content, then change nothing else:

${SKILL_MD}`;
