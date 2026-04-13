# Plugin System

## Plugin Types

- **Server plugins**: Extend backend (tools, auth, chat hooks). Export `server` in module.
- **TUI plugins**: Extend terminal UI (commands, routes, themes). Export `tui` in module.
- A single module cannot export both `server` and `tui`.

## Package Entry Points

- Plugins use `exports["./server"]` or `exports["./tui"]` as entry points.
- If `exports` exists, loader **never falls back** to `exports["."]` or `main`.
- Version compatibility: declare `engines.opencode` in package.json as semver range.

## Tool Definition

- Import `tool` helper from `@opencode-ai/plugin` — not from `@opencode-ai/plugin/tool`.
- `tool.schema` exposes Zod for argument schemas.
- Tool execute receives `ToolContext` with `sessionID`, `directory`, `worktree`, `abort` signal.

## Internal Plugins

- Built-in plugins (Codex, Copilot, GitLab, Poe, Cloudflare) are imported directly from `packages/opencode/src/plugin/`.
- They don't require npm installation and are always loaded.

## Vector Memory & RAG Integration

- Plugins can hook into `experimental.session.compacting` to inject context during session compaction.
- `experimental.chat.messages.transform` allows modifying all messages before compaction summarization.
- `plugin-system` type in VectorMemory gets score boost for plugin-related queries.
- Files named `plugin-implementation.md` in PLANS/ are auto-tagged as `plugin-system` type.
