# TraceDeck

TraceDeck is a codebase intelligence engine and VS Code extension that indexes TypeScript, JavaScript, Python, and SQL codebases into an interactive call graph, surfaces side-effect and criticality signals, and pairs with your existing AI assistant (**zero API keys required**) without ever modifying source files.

## Packages

- [`packages/engine`](packages/engine): Tree-sitter & static indexer, call graph, flow tracing, criticality & effect signals, folder summaries, and `.tracedeck/` card store.
- [`packages/vscode`](packages/vscode): VS Code extension providing CodeLens, Hover, one sidebar tree, an Inspector dock and editor tab, a bottom-panel call graph, and change review (marks, scope check, history).

## Quick Start (Use Locally)

1. Build & package the `.vsix`:

   ```bash
   npm run typecheck
   npm run build
   npm run package
   ```

2. Install the generated `.vsix` into VS Code (or Antigravity / Cursor):

   ```bash
   code --install-extension packages/vscode/tracedeck-vscode-0.4.1.vsix
   ```

3. Open any project, click the **TraceDeck** icon in the Activity Bar, and run **Set up AI skill** (`tracedeck.installSkill`) to install `.agents/skills/tracedeck/SKILL.md` and `.claude/skills/tracedeck/SKILL.md` in your repo.

## For big codebases

- `.tracedeckignore` at the project root (gitignore-style: `vendor/`, `src/gen/**`, `*.pb.go`) keeps vendored and generated code out of the index.
- `tracedeck.maxFiles` raises the 10,000-file cap.
- The CLI gives agents (and you) an orientation without reading folders: `map`, `find`, `hubs`, `dead`, `cycles`, `flow`, `path`, `tests`, plus `blast` and `review`. Run `.tracedeck/bin/tracedeck` with no arguments for usage.

## Development & Testing

Run all unit tests and typechecks from the repo root:

```bash
npm test
npm run typecheck
npm run smoke   # loads the built extension in a real VS Code
```

## Publishing to the VS Code Marketplace

1. Ensure your publisher ID (`pouyashahrdami`) is registered in the [Visual Studio Marketplace Publisher Portal](https://marketplace.visualstudio.com/manage).
2. Create an Azure DevOps Personal Access Token (PAT) with **Marketplace (Manage)** scope.
3. Log in and publish from `packages/vscode`:

   ```bash
   cd packages/vscode
   npx @vscode/vsce login pouyashahrdami
   npx @vscode/vsce publish --no-dependencies
   ```
