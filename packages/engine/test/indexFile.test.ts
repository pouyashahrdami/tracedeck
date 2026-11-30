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

  it("captures Python decorators, async defs, and __main__ entrypoints", async () => {
    const py = [
      `@app.get("/items")`,
      `async def list_items(limit: int = 10) -> list:`,
      `    return fetch_items(limit)`,
      ``,
      `if __name__ == "__main__":`,
      `    main()`,
    ].join("\n");
    const units = await indexFile({ path: "app.py", source: py, lang: "python" });
    const listItems = units.find((u) => u.name === "list_items")!;
    expect(listItems).toBeDefined();
    expect(listItems.decorators).toEqual([`@app.get("/items")`]);
    expect(listItems.calls).toEqual(["fetch_items"]);

    const mainEntry = units.find((u) => u.name === "__main__")!;
    expect(mainEntry).toBeDefined();
    expect(mainEntry.exported).toBe(true);
    expect(mainEntry.calls).toEqual(["main"]);
  });

  it("extracts class-field arrow functions, object-literal methods, and per-declarator ranges", async () => {
    const src = `export class Service {
  run = (id: string) => fetchItem(id);
}

export const handlers = {
  onSave(data: string) {
    return persist(data);
  },
};

const first = () => 1,
  second = () => 2;
`;
    const units = await indexFile({ path: "svc.ts", source: src, lang: "typescript" });
    const byName = Object.fromEntries(units.map((u) => [u.qualifiedName, u]));
    expect(byName["Service.run"]).toMatchObject({ kind: "method", exported: true, calls: ["fetchItem"] });
    expect(byName["handlers.onSave"]).toMatchObject({ kind: "method", exported: true, calls: ["persist"] });
    expect(byName["first"]?.startLine).toBe(10);
    expect(byName["first"]?.endLine).toBe(10);
    expect(byName["second"]?.startLine).toBe(11);
    expect(byName["second"]?.endLine).toBe(11);
  });
});
