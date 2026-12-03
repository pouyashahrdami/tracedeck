// Runs inside a real VS Code extension host (see scripts/smoke-review.sh): the AI review flow end to end on a scratch repo.
// Dialogs are answered by stubs (the host cannot click), everything else is the real extension.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = cond();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

exports.run = async function () {
  const problems = [];
  const check = (ok, what) => ok || problems.push(what);
  const shown = [];
  try {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const ext = vscode.extensions.all.find((e) => e.id.toLowerCase() === "pouyashahrdami.tracedeck-vscode");
    await ext.activate();

    const answer = (kind) => async (msg, ...rest) => {
      shown.push(`${kind}: ${msg}`);
      const items = rest.filter((x) => typeof x === "string");
      return items.find((i) => /Enable for this workspace|Open review/.test(i));
    };
    vscode.window.showInformationMessage = answer("info");
    vscode.window.showWarningMessage = answer("warn");
    vscode.window.showErrorMessage = answer("error");
    let picked;
    vscode.window.showQuickPick = async (items) => (picked = (await items)[0]);

    // 1. Review with AI: consent, scope pick, prompt lands on the clipboard (no AI extension here)
    await vscode.commands.executeCommand("tracedeck.reviewWithAi");
    check(picked?.label === "Uncommitted changes", "scope pick offered 'Uncommitted changes' first");
    const prompt = await vscode.env.clipboard.readText();
    check(prompt.includes("Deciding what a human must review"), "prompt carries the review guide");
    check(prompt.includes(".tracedeck/verdict.json") && prompt.includes('"base": "HEAD"'), "prompt names the verdict file and base");
    check(prompt.includes("without --base"), "prompt says no --base for uncommitted changes");

    // 2. The agent writes its verdict: the watcher notices and offers the review
    shown.length = 0;
    fs.mkdirSync(path.join(root, ".tracedeck"), { recursive: true });
    fs.writeFileSync(path.join(root, ".tracedeck", "verdict.json"), JSON.stringify({ base: "HEAD", items: [
      { unit: "src/pay.ts#applyDiscount", level: "HIGH", why: "Rounds the total; every checkout path calls it", check: "Math.round on dollars vs cents" },
      { unit: "src/pay.ts#slug", level: "LOW", why: "trim only", check: "" },
    ] }));
    await until(() => shown.find((m) => m.includes("AI review ready. 1 HIGH, 0 MEDIUM, 1 LOW")), "the 'AI review ready' toast");

    // 3. "Open review" shows the queue in an editor
    const doc = await until(() => vscode.workspace.textDocuments.find((d) => d.getText().includes("Review these first") && d.getText().includes("AI verdict")), "the review document");
    const text = doc.getText();
    check(/1\. `applyDiscount`[^\n]*HIGH \(AI\) · static LOW[^\n]*AI raised from LOW/.test(text), "applyDiscount shows HIGH (AI), raised from LOW");
    check(text.includes("AI: Rounds the total") && text.includes("check: Math.round"), "AI reason and check are shown");
    check(text.indexOf("`applyDiscount`") < text.indexOf("`slug`"), "AI's HIGH is listed before its LOW");

    // CodeLens above the function carries the AI's level, ahead of the static one
    const pay = await vscode.workspace.openTextDocument(path.join(root, "src", "pay.ts"));
    const lenses = await vscode.commands.executeCommand("vscode.executeCodeLensProvider", pay.uri);
    const titles = lenses.map((l) => l.command?.title ?? "");
    const aiAt = titles.findIndex((t) => /AI: HIGH · Rounds the total/.test(t));
    check(aiAt >= 0, "CodeLens shows 'AI: HIGH' with the reason");
    check(aiAt === 0 || titles.slice(0, aiAt).every((t) => !/LOW|Ask my AI/.test(t)), "the AI lens comes before the static one");
    check(titles.some((t) => /AI: LOW · trim only/.test(t)), "CodeLens shows the AI's LOW for slug");

    // 4. Install review hook: creates the file, then is idempotent
    const settings = path.join(root, ".claude", "settings.json");
    shown.length = 0;
    await vscode.commands.executeCommand("tracedeck.installReviewHook");
    const written = fs.existsSync(settings) ? fs.readFileSync(settings, "utf8") : "";
    check(written.includes("--require-verdict") && written.includes("stop_hook_active"), "hook written to .claude/settings.json");
    check(shown.some((m) => m.includes("keep working until it has written")), "hook install confirmed to the user");
    await vscode.commands.executeCommand("tracedeck.installReviewHook");
    check(fs.readFileSync(settings, "utf8") === written && shown.some((m) => m.includes("already installed")), "second install changes nothing");
    fs.writeFileSync(settings, "{broken");
    await vscode.commands.executeCommand("tracedeck.installReviewHook");
    check(fs.readFileSync(settings, "utf8") === "{broken" && shown.some((m) => m.startsWith("error:")), "a broken settings file is left alone, with an error");
  } catch (err) {
    problems.push(String(err && err.message ? err.message : err));
  }
  fs.writeFileSync(process.env.SMOKE_OUT, JSON.stringify({ ok: problems.length === 0, problems, shown }, null, 1));
};
