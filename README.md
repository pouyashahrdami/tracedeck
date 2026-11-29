# TraceDeck

TraceDeck is a codebase intelligence engine and VS Code extension that indexes TypeScript, JavaScript, Python, and SQL codebases into an interactive call graph, surfaces side-effect and criticality signals, and pairs with your existing AI assistant (**zero API keys required**) without ever modifying source files.

## Screenshots

### Interactive Inspector & Call Graph
![TraceDeck Inspector & Call Graph](packages/vscode/media/screenshots/inspector-graph.png)

### Execution Flow Trace
![TraceDeck Flow Trace](packages/vscode/media/screenshots/flow-trace.png)

### Sidebar HUD
![TraceDeck Sidebar HUD](packages/vscode/media/screenshots/sidebar-hud.png)

## Packages

- [`packages/engine`](packages/engine): Tree-sitter & static indexer, call graph, flow tracing, criticality & effect signals, folder summaries, and `.tracedeck/` card store.
- [`packages/vscode`](packages/vscode): VS Code extension providing CodeLens, Hover, Activity Bar HUD & Explorer, and the interactive Inspector & Graph webview.

## Quick Start (Use Locally)

1. Build & package the `.vsix`:

   ```bash
   npm run typecheck
   npm run build
   npm run package
   ```

2. Install the generated `.vsix` into VS Code (or Antigravity / Cursor):

   ```bash
   code --install-extension packages/vscode/tracedeck-vscode-0.1.0.vsix
   ```

3. Open any project, click the **TraceDeck** icon in the Activity Bar, and run **Set up AI skill** (`tracedeck.installSkill`) to install `.agents/skills/tracedeck/SKILL.md` and `.claude/skills/tracedeck/SKILL.md` in your repo.

## Development & Testing

Run all unit tests and typechecks from the repo root:

```bash
npm test
npm run typecheck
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
