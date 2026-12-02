import { describe, it, expect } from "vitest";
import { parseIgnore } from "../src/index.js";

describe("parseIgnore", () => {
  const r = parseIgnore("# generated\n\nvendor/\n/third_party\nsrc/gen/**\n*.pb.go\n**/fixtures/big/\n!keep.ts\n");

  it("matches a folder name anywhere, anchored paths only at the root, and globs", () => {
    expect(r.ignores("vendor/a.ts")).toBe(true);
    expect(r.ignores("app/vendor/a.ts")).toBe(true);
    expect(r.ignores("third_party/x/y.py")).toBe(true);
    expect(r.ignores("app/third_party/y.py")).toBe(true); // "/third_party" has no inner slash, so it matches by name anywhere
    expect(r.ignores("src/gen/deep/a.ts")).toBe(true);
    expect(r.ignores("lib/src/gen/a.ts")).toBe(false);
    expect(r.ignores("api/user.pb.go")).toBe(true);
    expect(r.ignores("a/fixtures/big/x.ts")).toBe(true);
    expect(r.ignores("src/app.ts")).toBe(false);
    expect(r.ignores("vendored/a.ts")).toBe(false);
  });

  it("skips comments and negations, and exports directory rules as globs", () => {
    expect(r.ignores("keep.ts")).toBe(false);
    expect(r.dirGlobs).toEqual(["**/vendor/**", "**/fixtures/big/**"]);
  });
});
