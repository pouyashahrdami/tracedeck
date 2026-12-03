import { describe, it, expect } from "vitest";
import { buildGraph, buildReviewMarkdown, indexFile, parseDiffRanges } from "../src/index.js";

const DIFF = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -2,0 +3,2 @@ x
+a
+b
@@ -9 +11 @@ y
-c
+d
diff --git a/gone.ts b/gone.ts
--- a/gone.ts
+++ /dev/null
@@ -1,3 +0,0 @@
-x
`;

describe("parseDiffRanges", () => {
  it("maps hunks to 0-based new-side ranges and ignores deleted files", () => {
    expect([...parseDiffRanges(DIFF)]).toEqual([["a.ts", [[2, 3], [10, 10]]]]);
  });
});

describe("buildReviewMarkdown", () => {
  it("ranks changed functions by risk and lists unindexed files", async () => {
    const src = `function a() {\n  fetch("/x");\n}\nfunction b() {\n  return 1;\n}\n`;
    const units = await indexFile({ path: "a.ts", source: src, lang: "typescript" });
    const md = buildReviewMarkdown(units, buildGraph(units), new Map([["a.ts", [[1, 1]]], ["README.md", [[0, 0]]]]));
    expect(md).toContain("1 changed functions across 1 files");
    expect(md).toContain("`a` (a.ts:1)");
    expect(md).not.toContain("`b`");
    expect(md).toContain("- README.md");
  });
  it("tags changed functions that no test reaches, and leaves tested ones alone", async () => {
    const lib = await indexFile({ path: "lib.ts", lang: "typescript", source: `function tested() {\n  fetch("/x");\n}\nfunction inner() {\n  fetch("/y");\n}\nfunction viaHelper() {\n  inner();\n}\nfunction lonely() {\n  fetch("/z");\n}\n` });
    const t = await indexFile({ path: "test/lib.test.ts", lang: "typescript", source: `function t1() {\n  tested();\n  viaHelper();\n}\n` });
    const units = [...lib, ...t];
    const all = new Map([["lib.ts", [[0, 11]] as [number, number][]]]);
    const md = buildReviewMarkdown(units, buildGraph(units), all);
    const line = (n: string) => md.split("\n").find((l) => l.includes(`\`${n}\``)) ?? "";
    expect(line("lonely")).toContain("untested");
    expect(line("tested")).not.toContain("untested");
    expect(line("inner")).not.toContain("untested");
  });
  it("known limit: a test calling a same-named function elsewhere counts as covering this one", async () => {
    const a = await indexFile({ path: "a.ts", lang: "typescript", source: `function save() {\n  fetch("/a");\n}\n` });
    const b = await indexFile({ path: "b.ts", lang: "typescript", source: `function save() {\n  fetch("/b");\n}\n` });
    const t = await indexFile({ path: "test/b.test.ts", lang: "typescript", source: `function t1() {\n  save();\n}\n` });
    const units = [...a, ...b, ...t];
    const md = buildReviewMarkdown(units, buildGraph(units), new Map([["a.ts", [[0, 2]] as [number, number][]]]));
    expect(md).not.toContain("untested"); // a.ts#save is really untested; the name-based graph cannot tell
  });
  it("flags changed functions outside the folder the task was meant to touch", async () => {
    const inside = await indexFile({ path: "web/ui.ts", lang: "typescript", source: `function draw() {\n  fetch("/ui");\n}\n` });
    const outside = await indexFile({ path: "api/db.ts", lang: "typescript", source: `function save() {\n  fetch("/db");\n}\n` });
    const sibling = await indexFile({ path: "web2/x.ts", lang: "typescript", source: `function other() {\n  fetch("/x");\n}\n` });
    const units = [...inside, ...outside, ...sibling];
    const changes = new Map([["web/ui.ts", [[0, 2]]], ["api/db.ts", [[0, 2]]], ["web2/x.ts", [[0, 2]]]] as [string, [number, number][]][]);
    const md = buildReviewMarkdown(units, buildGraph(units), changes, { scope: "web" });
    const line = (n: string) => md.split("\n").find((l) => l.includes(`\`${n}\``)) ?? "";
    expect(line("draw")).not.toContain("outside scope");
    expect(line("save")).toContain("outside scope");
    expect(line("other")).toContain("outside scope"); // "web2" is not inside "web"
    expect(md).toContain("2 of 3 changed functions are outside `web/`");
    expect(buildReviewMarkdown(units, buildGraph(units), changes)).not.toContain("outside scope");
  });
  it("shows recent commit subjects as the why under a changed function", async () => {
    const units = await indexFile({ path: "a.ts", lang: "typescript", source: `function a() {\n  fetch("/a");\n}\nfunction b() {\n  fetch("/b");\n}\n` });
    const why = new Map([[units[0]!.id, ["fix: retry on 502", "feat: add a()"]]]);
    const md = buildReviewMarkdown(units, buildGraph(units), new Map([["a.ts", [[0, 5]]]]), { why });
    expect(md).toContain("   history: fix: retry on 502; feat: add a()");
    expect(md.match(/history:/g)).toHaveLength(1);
  });
  it("says what sits upstream of a change and how many callers are certain", async () => {
    const a = await indexFile({ path: "a.ts", lang: "typescript", source: `export function route() {\n  charge();\n}\nfunction charge() {\n  stripe.charge();\n}\nfunction util() {\n  return 1;\n}\n` });
    const b = await indexFile({ path: "b.ts", lang: "typescript", source: `function util() {\n  return 2;\n}\n` });
    const c = await indexFile({ path: "c.ts", lang: "typescript", source: `function user() {\n  util();\n}\n` });
    const units = [...a, ...b, ...c];
    const md = buildReviewMarkdown(units, buildGraph(units), new Map([["a.ts", [[4, 4], [7, 7]] as [number, number][]]]));
    const charge = md.split("\n").find((l) => l.includes("`charge`"))!;
    const util = md.split("\n").find((l) => l.includes("`util`"))!;
    expect(charge).toContain("1 entry points");
    expect(charge).not.toContain("certain"); // every link is by a unique name
    expect(util).toContain("0 certain"); // `util` is defined twice, so who calls this one is a guess
  });
});
