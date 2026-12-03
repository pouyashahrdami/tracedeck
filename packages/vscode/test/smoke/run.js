// Runs inside a real VS Code extension host (see scripts/smoke.sh): the extension must activate and register its commands.
const vscode = require("vscode");
const fs = require("fs");

const EXPECTED = ["tracedeck.enable", "tracedeck.search", "tracedeck.blastRadius", "tracedeck.reviewChanges", "tracedeck.reviewWithAi", "tracedeck.showAiReview", "tracedeck.installReviewHook", "tracedeck.tour", "tracedeck.insights"];

exports.run = async function () {
  const ext = vscode.extensions.all.find((e) => e.id.toLowerCase() === "pouyashahrdami.tracedeck-vscode");
  const problems = [];
  if (!ext) problems.push("extension not found");
  else {
    await ext.activate();
    const have = new Set(await vscode.commands.getCommands(true));
    for (const c of EXPECTED) if (!have.has(c)) problems.push(`command missing: ${c}`);
  }
  fs.writeFileSync(process.env.SMOKE_OUT, JSON.stringify({ ok: problems.length === 0, problems }));
};
