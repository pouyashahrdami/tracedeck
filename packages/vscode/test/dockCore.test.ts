import { describe, expect, it } from "vitest";
import { primaryAction, riskSentence } from "../src/dockCore.js";

describe("riskSentence", () => {
  it("states reach and what the unit touches", () => {
    const s = riskSentence({ level: "HIGH", entryPoints: 3, callers: 14, tags: ["filesystem", "exec"] });
    expect(s.lead).toBe("High risk.");
    expect(s.rest).toBe("A change reaches 3 entry points through 14 callers. Touches the filesystem, other processes.");
  });
  it("uses singular forms and omits Touches when clean", () => {
    expect(riskSentence({ level: "LOW", entryPoints: 1, callers: 1, tags: [] }).rest).toBe(
      "A change reaches 1 entry point through 1 caller.",
    );
  });
  it("says how many callers are certain when some come through shared names", () => {
    const s = riskSentence({ level: "LOW", entryPoints: 2, callers: 14, sure: 5, tags: [] });
    expect(s.rest).toBe("A change reaches 2 entry points through 14 callers (5 certain, 9 via names shared with other functions).");
    expect(riskSentence({ level: "LOW", entryPoints: 2, callers: 4, sure: 4, tags: [] }).rest).not.toContain("certain");
  });
  it("says so when nothing calls it", () => {
    expect(riskSentence({ level: "MEDIUM", entryPoints: 0, callers: 0, tags: [] }).rest).toBe("Nothing in the index calls this.");
  });
});

describe("primaryAction", () => {
  it("picks by card state", () => {
    expect(primaryAction(undefined)?.label).toBe("Ask AI");
    expect(primaryAction("stale")?.label).toBe("Re-ask AI");
    expect(primaryAction("fresh")).toBeUndefined();
  });
});
