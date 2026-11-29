import { describe, it, expect } from "vitest";
import { scoreCriticality, type Signals } from "../src/index.js";

const quiet: Signals = {
  callerCount: 0, callerFiles: 0, calleeCount: 0, exported: false,
  sensitive: [], lineCount: 3, complexity: 1,
};

describe("scoreCriticality", () => {
  it("rates an isolated private helper LOW with no reasons", () => {
    const r = scoreCriticality(quiet);
    expect(r.level).toBe("LOW");
    expect(r.score).toBe(0);
    expect(r.reasons).toEqual([]);
  });

  it("rates a widely used payment function HIGH and explains why", () => {
    const r = scoreCriticality({
      ...quiet, callerCount: 14, callerFiles: 6, exported: true,
      sensitive: ["payment", "database"], complexity: 9, lineCount: 60,
    });
    expect(r.level).toBe("HIGH");
    expect(r.reasons).toContain("Called from 14 places across 6 other files");
    expect(r.reasons).toContain("Touches payment");
    expect(r.reasons).toContain("Part of the exported public surface");
  });

  it("never lowers the score when callers increase, and stays within 0-100", () => {
    let prev = -1;
    for (const callerCount of [0, 1, 5, 20, 200, 5000]) {
      const { score } = scoreCriticality({ ...quiet, callerCount, callerFiles: callerCount, exported: true, sensitive: ["payment", "auth", "database", "network", "filesystem"], complexity: 500 });
      expect(score).toBeGreaterThanOrEqual(prev);
      expect(score).toBeLessThanOrEqual(100);
      prev = score;
    }
  });

  it("puts a moderately used exported function in MEDIUM", () => {
    const r = scoreCriticality({ ...quiet, callerCount: 4, callerFiles: 2, exported: true });
    expect(r.level).toBe("MEDIUM");
  });

  it("is deterministic", () => {
    const s: Signals = { ...quiet, callerCount: 3, sensitive: ["network"] };
    expect(scoreCriticality(s)).toEqual(scoreCriticality(s));
  });
});
