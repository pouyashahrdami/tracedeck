import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SKILL_MD, skillHash, upgradeSkill } from "../src/skill.js";

// The skill text exactly as v0.3.3 shipped it.
const v033 = () => readFileSync(path.join(__dirname, "fixtures", "skill-v0.3.3.md"), "utf8");

const v042 = () => readFileSync(path.join(__dirname, "fixtures", "skill-v0.4.2.md"), "utf8");

const v050 = () => readFileSync(path.join(__dirname, "fixtures", "skill-v0.5.0.md"), "utf8");

describe("upgradeSkill", () => {
  it("refreshes the 0.5.0 skill and teaches the AI verdict", () => {
    expect(upgradeSkill(v050())).toBe(SKILL_MD);
    expect(SKILL_MD).toContain(".tracedeck/verdict.json");
    expect(SKILL_MD).toContain("--require-verdict");
  });

  it("refreshes the 0.4.x skill and documents the exploration commands", () => {
    expect(upgradeSkill(v042())).toBe(SKILL_MD);
    expect(SKILL_MD).toContain(".tracedeck/bin/tracedeck map");
  });

  it("documents the CLI", () => {
    expect(SKILL_MD).toContain(".tracedeck/bin/tracedeck blast");
    expect(SKILL_MD).toContain("--forbid");
  });

  it("refreshes a file that is exactly an older shipped version", () => {
    expect(upgradeSkill(v033())).toBe(SKILL_MD);
    expect(upgradeSkill(v033().replace(/\n/g, "\r\n") + "\n")).toBe(SKILL_MD); // CRLF checkout, trailing newline
  });

  it("never overwrites a user's edits, the current text, or unrelated files", () => {
    expect(upgradeSkill(v033() + "\nAlways run lint first.\n")).toBeUndefined();
    expect(upgradeSkill(SKILL_MD)).toBeUndefined();
    expect(upgradeSkill("---\nname: something-else\n---\n")).toBeUndefined();
  });

  it("the current text is not registered as outdated", () => {
    expect(skillHash(SKILL_MD)).not.toBe(skillHash(v033()));
  });
});
