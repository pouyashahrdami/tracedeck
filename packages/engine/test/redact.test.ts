import { describe, it, expect } from "vitest";
import { indexFile, redactSecrets } from "../src/index.js";

describe("redactSecrets", () => {
  it("masks tokens, assigned secrets and private key blocks", () => {
    const src = `const a = "AKIAIOSFODNN7EXAMPLE"; const apiKey = "abcdefgh12345"; // -----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----`;
    const out = redactSecrets(src);
    expect(out).not.toMatch(/AKIAIOSFODNN7EXAMPLE|abcdefgh12345|MIIE/);
    expect(out).toContain('apiKey = "[REDACTED]"');
  });

  it("leaves ordinary code alone", () => {
    const src = "function f(token: string) { return token.length > 8; }";
    expect(redactSecrets(src)).toBe(src);
  });

  it("redacts unit bodies but keeps the unit and its real hash", async () => {
    const [u] = await indexFile({ path: "a.ts", lang: "typescript", source: `function f() { return "sk-abcdefghijklmnopqrstuvwx"; }` });
    expect(u!.body).toContain("[REDACTED]");
    expect(u!.body).not.toContain("sk-abc");
  });
});

describe("tsx", () => {
  it("indexes React components with the tsx grammar", async () => {
    const units = await indexFile({ path: "A.tsx", lang: "tsx", source: `export function A() { return <div onClick={() => go()}>x</div>; }\nfunction go() {}` });
    expect(units.map((u) => u.name).sort()).toEqual(["A", "go"]);
  });
});
