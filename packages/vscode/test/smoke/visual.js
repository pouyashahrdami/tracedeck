// Runs in a real VS Code extension host: puts the AI review on screen (toast, then review document) and waits for
// scripts/visual-review.sh to take window screenshots between steps, signalled by marker files in $VISUAL_DIR.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const marker = (n) => fs.writeFileSync(path.join(process.env.VISUAL_DIR, n), "");
const waitFor = async (n) => { while (!fs.existsSync(path.join(process.env.VISUAL_DIR, n))) await sleep(200); };

exports.run = async function () {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const ext = vscode.extensions.all.find((e) => e.id.toLowerCase() === "pouyashahrdami.tracedeck-vscode");
  await ext.activate();
  const real = vscode.window.showInformationMessage;
  // only the consent modal is answered for the user; the toast under test is the real one
  vscode.window.showInformationMessage = (msg, ...rest) => (rest[0]?.modal ? Promise.resolve(rest[1]) : real.call(vscode.window, msg, ...rest));
  await vscode.commands.executeCommand("tracedeck.enable");
  await sleep(2500); // index
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(path.join(root, "src", "pay.ts")));
  fs.mkdirSync(path.join(root, ".tracedeck"), { recursive: true });
  fs.writeFileSync(path.join(root, ".tracedeck", "verdict.json"), JSON.stringify({ base: "HEAD", items: [
    { unit: "src/pay.ts#applyDiscount", level: "HIGH", why: "Rounds the amount sent to the payment API; every checkout path charges this figure", check: "Math.round on cents is right, but confirm the API takes cents and add a test for a 33% coupon" },
    { unit: "src/util.ts#slug", level: "LOW", why: "Trim only; no callers outside tests", check: "" },
  ] }));
  await sleep(3000);
  marker("toast");
  await waitFor("go2");
  await vscode.commands.executeCommand("tracedeck.showAiReview");
  await sleep(2000);
  marker("review");
  await waitFor("done");
  fs.writeFileSync(process.env.SMOKE_OUT, JSON.stringify({ ok: true }));
};
