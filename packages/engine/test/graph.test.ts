import { describe, it, expect } from "vitest";
import { buildGraph, indexFile, type Unit } from "../src/index.js";

async function project(files: Record<string, string>): Promise<Unit[]> {
  const all: Unit[] = [];
  for (const [path, source] of Object.entries(files)) {
    const lang = path.endsWith(".py") ? "python" : "typescript";
    all.push(...(await indexFile({ path, source, lang })));
  }
  return all;
}

describe("buildGraph import & scope resolution", () => {
  it("does not treat Object.prototype names (toString, constructor) as imports", async () => {
    const units = await project({
      "src/b.ts": "export function other() { return 1; }",
      "src/a.ts": `import { other } from "./b.js";
export function run(x: object) { return other() + x.toString() + x.constructor.name; }`,
    });
    expect(() => buildGraph(units)).not.toThrow();
  });

  it("resolves imported calls to the imported file without colliding on same-named exports", async () => {
    const units = await project({
      "src/repoA.ts": "export function save() { return 1; }",
      "src/repoB.ts": "export function save() { return 2; }",
      "src/handler.ts": `import { save } from "./repoA.js";
export function handle() { return save(); }`,
    });
    const g = buildGraph(units);
    const callees = g.calleesOf("src/handler.ts#handle").map((u) => u.id);
    expect(callees).toEqual(["src/repoA.ts#save"]);
  });

  it("prefers same-file definitions over unrelated same-named functions in other files", async () => {
    const units = await project({
      "src/a.ts": `function save() { return 1; }
export function run() { return save(); }`,
      "src/b.ts": "export function save() { return 2; }",
    });
    const g = buildGraph(units);
    const callees = g.calleesOf("src/a.ts#run").map((u) => u.id);
    expect(callees).toEqual(["src/a.ts#save"]);
  });

  it("resolves Python from-imports to the matching module", async () => {
    const units = await project({
      "pkg/repo_a.py": "def save():\n    return 1\n",
      "pkg/repo_b.py": "def save():\n    return 2\n",
      "pkg/handler.py": "from .repo_a import save\n\ndef handle():\n    return save()\n",
    });
    const g = buildGraph(units);
    const callees = g.calleesOf("pkg/handler.py#handle").map((u) => u.id);
    expect(callees).toEqual(["pkg/repo_a.py#save"]);
  });
});

describe("builtin method names", () => {
  it("does not link array.push() to a project function named push, but still honors same-file and imported ones", () => {
    const mk = (path: string, name: string, calls: string[], imports?: Record<string, string>) =>
      ({ id: `${path}#${name}`, name, qualifiedName: name, kind: "function", path, startLine: 0, endLine: 1, bodyHash: "", exported: true, calls, body: "", imports }) as Unit;
    const units = [mk("a.ts", "push", []), mk("b.ts", "run", ["push"]), mk("c.ts", "go", ["push"], { push: "./a" }), mk("a.ts", "self", ["push"])];
    const g = buildGraph(units);
    expect(g.callersOf("a.ts#push").map((u) => u.id).sort()).toEqual(["a.ts#self", "c.ts#go"]);
  });
});

describe("name fan-out", () => {
  it("drops the global name guess when too many functions share the name, but keeps imported ones", () => {
    const mk = (path: string, name: string, calls: string[], imports?: Record<string, string>) =>
      ({ id: `${path}#${name}`, name, qualifiedName: name, kind: "function", path, startLine: 0, endLine: 1, bodyHash: "", exported: true, calls, body: "", imports }) as Unit;
    const dups = Array.from({ length: 30 }, (_, i) => mk(`d${i}.ts`, "dispose", []));
    const g = buildGraph([...dups, mk("x.ts", "run", ["dispose"]), mk("y.ts", "go", ["dispose"], { dispose: "./d3" })]);
    expect(g.calleesOf("x.ts#run")).toEqual([]);
    expect(g.calleesOf("y.ts#go").map((u) => u.id)).toEqual(["d3.ts#dispose"]);
  });
});
