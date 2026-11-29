# Changelog

## 0.1.1

- Use absolute GitHub raw image URLs in Marketplace README so screenshots render cleanly on the VS Code Marketplace page.

## 0.1.0

- Initial release of **TraceDeck** for VS Code.
- Multi-language tree-sitter & static indexer for TypeScript, JavaScript, Python, and SQL.
- Zero-API-key BYO-Agent workflow (Claude Code, Codex, Antigravity, Cursor, VS Code Chat, Terminal, Clipboard) writing JSON cards under `.tracedeck/` without modifying source files.
- Inline **CodeLens** and **Hover** cards with summary, purpose, criticality, side effects, and gotchas.
- **Left Sidebar HUD & Explorer**: live unit search, `Start | Effects | Recent` tabs, folder context strip, and coverage tree.
- **Right Inspector Workbench**: interactive pan/zoom SVG call-graph (`Unit` and `File` modes), collapsible `Flow` trace tree with `Effects & Warnings` filter, `Copy MD`, and smart follow-up prompt chips.
