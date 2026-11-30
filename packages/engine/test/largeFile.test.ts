import { describe, expect, it } from "vitest";
import { indexFile } from "../src/index.js";

describe("very large source files", () => {
  it("indexes a 22k-line, 700 KB file and finds every function", async () => {
    let src = "";
    for (let i = 0; i < 1000; i++) {
      src += `export function f${i}(a: number) {\n`;
      for (let j = 0; j < 18; j++) src += `  const v${j} = a + ${j}; // line of work\n`;
      src += `  return f${(i + 1) % 1000}(a) + v1;\n}\n\n`;
    }
    expect(src.split("\n").length).toBeGreaterThan(20_000);
    const units = await indexFile({ path: "big.ts", source: src, lang: "typescript" });
    expect(units).toHaveLength(1000);
  }, 20_000);
});
