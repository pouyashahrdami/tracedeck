import { describe, it, expect } from "vitest";
import { indexFile } from "../src/index.js";

const TS = `export function validateToken(token: string): boolean {
  return checkSignature(token) && !isExpired(token);
}

function helper() {
  return 1;
}

export class Cart {
  total() {
    return helper();
  }
}
`;

describe("indexFile", () => {
  it("finds functions, classes and methods with names and line ranges (TypeScript)", async () => {
    const units = await indexFile({ path: "src/a.ts", source: TS, lang: "typescript" });
    const byName = Object.fromEntries(units.map((u) => [u.qualifiedName, u]));

    expect(Object.keys(byName).sort()).toEqual(["Cart", "Cart.total", "helper", "validateToken"]);
    expect(byName["validateToken"]).toMatchObject({
      id: "src/a.ts#validateToken",
      kind: "function",
      startLine: 0,
      endLine: 2,
      exported: true,
    });
    expect(byName["helper"]!.exported).toBe(false);
    expect(byName["Cart.total"]!.kind).toBe("method");
  });

  it("records the identifiers each unit calls", async () => {
    const units = await indexFile({ path: "src/a.ts", source: TS, lang: "typescript" });
    const v = units.find((u) => u.name === "validateToken")!;
    expect(v.calls.sort()).toEqual(["checkSignature", "isExpired"]);
  });

  it("bodyHash ignores whitespace-only edits but changes with real edits", async () => {
    const a = await indexFile({ path: "a.ts", source: "function f() { return 1; }", lang: "typescript" });
    const b = await indexFile({ path: "a.ts", source: "function f() {\n\n    return 1;\n  }", lang: "typescript" });
    const c = await indexFile({ path: "a.ts", source: "function f() { return 2; }", lang: "typescript" });
    expect(a[0]!.bodyHash).toBe(b[0]!.bodyHash);
    expect(a[0]!.bodyHash).not.toBe(c[0]!.bodyHash);
  });

  it("finds Python functions, classes and methods", async () => {
    const py = `def top(x):\n    return helper(x)\n\nclass Repo:\n    def save(self):\n        db.write(1)\n`;
    const units = await indexFile({ path: "m.py", source: py, lang: "python" });
    expect(units.map((u) => u.qualifiedName).sort()).toEqual(["Repo", "Repo.save", "top"]);
    expect(units.find((u) => u.name === "top")!.calls).toEqual(["helper"]);
  });
});
