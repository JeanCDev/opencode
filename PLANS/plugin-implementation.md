# Plugin Implementation Plan for OpenCode

## Overview

OpenCode has a mature plugin system with two plugin types:

- **Server Plugins**: Extend backend functionality (tools, auth, chat hooks, provider hooks)
- **TUI Plugins**: Extend the terminal UI with commands, routes, and themes

This plan covers creating a **server plugin** that can be installed via npm or local file path.

---

## Existing Plugin Architecture

### Package Structure

```
packages/plugin/           # Plugin SDK types and interfaces
  src/
    index.ts              # Hooks, Plugin, PluginInput types
    tool.ts               # ToolDefinition, tool() helper, ToolContext
    tui.ts                # TUI plugin types
    shell.ts              # BunShell type
    example.ts            # Minimal example plugin
  src/index.ts exports:
    - Hooks interface with all hook types
    - Plugin, PluginModule types
    - PluginInput, PluginOptions
    - AuthHook, ProviderHook types

packages/opencode/src/plugin/
  index.ts               # Plugin Service with trigger(), list(), init()
  loader.ts              # Plugin resolution and loading
  shared.ts              # Plugin compatibility, source detection
  install.ts             # Plugin installation from npm/file paths
  codex.ts               # Example: Codex auth plugin
  github-copilot/        # Example: GitHub Copilot auth
  cloudflare.ts          # Example: Cloudflare auth plugins
```

---

## Plugin Types

### Server Plugin

```typescript
// Package shape
{
  "name": "@my/plugin",
  "exports": {
    "./server": "./dist/server.js"
  }
}

// Module export
import type { Plugin, PluginModule } from "@opencode-ai/plugin"

const plugin: Plugin = async (input, options) => {
  return {
    tool: { /* tool definitions */ },
    auth: { /* auth hook */ },
    provider: { /* provider hook */ },
    event: async ({ event }) => { /* handle events */ },
    config: async (cfg) => { /* react to config changes */ },
    "chat.message": async (input, output) => { /* modify messages */ },
    "chat.params": async (input, output) => { /* modify LLM params */ },
    "tool.execute.before": async (input, output) => { /* pre-tool execution */ },
    "tool.execute.after": async (input, output) => { /* post-tool execution */ },
  }
}

export default { server: plugin }
```

### TUI Plugin

```typescript
// Package shape
{
  "name": "@my/tui-plugin",
  "exports": {
    "./tui": "./dist/tui.js"
  },
  "oc-themes": ["./themes/mytheme.json"]
}

// Module export (SolidJS)
import type { TuiPlugin, TuiPluginModule } from "@opencode-ai/plugin/tui"

const tui: TuiPlugin = async (api, options, meta) => {
  api.command.register(() => [
    { title: "My Command", value: "my.command", onSelect: () => {} }
  ])
  api.route.register([{ name: "my-route", render: () => <box>...</box> }])
}

export default { id: "my.tui", tui }
```

---

## Available Hooks

### Core Hooks

| Hook     | Input              | Output | Purpose                     |
| -------- | ------------------ | ------ | --------------------------- |
| `event`  | `{ event: Event }` | -      | Subscribe to all bus events |
| `config` | `Config`           | -      | React to config changes     |

### Tool Hooks

| Hook                  | Input                               | Output                              | Purpose                           |
| --------------------- | ----------------------------------- | ----------------------------------- | --------------------------------- |
| `tool`                | -                                   | `{ [key: string]: ToolDefinition }` | Register custom tools             |
| `tool.definition`     | `{ toolID: string }`                | `{ description, parameters }`       | Modify tool descriptions          |
| `tool.execute.before` | `{ tool, sessionID, callID }`       | `{ args }`                          | Modify tool args before execution |
| `tool.execute.after`  | `{ tool, sessionID, callID, args }` | `{ title, output, metadata }`       | Handle tool results               |

### Chat Hooks

| Hook                                   | Input                                                 | Output                       | Purpose                      |
| -------------------------------------- | ----------------------------------------------------- | ---------------------------- | ---------------------------- |
| `chat.message`                         | `{ sessionID, agent?, model?, messageID?, variant? }` | `{ message, parts }`         | Modify incoming messages     |
| `chat.params`                          | `{ sessionID, agent, model, provider, message }`      | `{ temperature, topP, ... }` | Modify LLM parameters        |
| `chat.headers`                         | `{ sessionID, agent, model, provider, message }`      | `{ headers }`                | Add custom HTTP headers      |
| `experimental.chat.messages.transform` | `{}`                                                  | `{ messages[] }`             | Transform all messages       |
| `experimental.chat.system.transform`   | `{ sessionID?, model }`                               | `{ system[] }`               | Transform system prompt      |
| `experimental.text.complete`           | `{ sessionID, messageID, partID }`                    | `{ text }`                   | Modify completed text        |
| `experimental.session.compacting`      | `{ sessionID }`                                       | `{ context[], prompt? }`     | Customize session compaction |

### Auth & Provider Hooks

| Hook       | Type           | Purpose                                        |
| ---------- | -------------- | ---------------------------------------------- |
| `auth`     | `AuthHook`     | Define authentication methods (OAuth, API key) |
| `provider` | `ProviderHook` | Add custom model providers                     |

### Other Hooks

| Hook                     | Input                               | Output       | Purpose                    |
| ------------------------ | ----------------------------------- | ------------ | -------------------------- |
| `permission.ask`         | `Permission`                        | `{ status }` | Handle permission requests |
| `command.execute.before` | `{ command, sessionID, arguments }` | `{ parts }`  | Pre-process commands       |
| `shell.env`              | `{ cwd, sessionID?, callID? }`      | `{ env }`    | Add environment variables  |

---

## Tool Definition

```typescript
import { tool } from "@opencode-ai/plugin"
import { z } from "zod"

const myTool = tool({
  description: "Description shown to the LLM",
  args: {
    filename: tool.schema.string().describe("File to process"),
    options: tool.schema.optional(
      tool.schema.object({
        verbose: tool.schema.boolean().default(false),
        count: tool.schema.number().int().min(1).max(100).default(10),
      }),
    ),
  },
  async execute(args, context) {
    // context provides:
    // - sessionID, messageID, agent
    // - directory, worktree
    // - abort signal for cancellation
    // - metadata() to set title/metadata
    // - ask() to request user permission

    // Return string result (shown to user)
    return `Processed ${args.filename}`
  },
})

export default {
  server: async (input) => ({
    tool: { myTool },
  }),
}
```

### ToolContext

```typescript
type ToolContext = {
  sessionID: string
  messageID: string
  agent: string
  directory: string // Current project directory
  worktree: string // Git worktree root
  abort: AbortSignal // Cancelled on timeout/interrupt
  metadata(input: { title?: string; metadata?: Record<string, any> }): void
  ask(input: AskInput): Effect<void>
}
```

---

## Authentication Hook

```typescript
const authPlugin = {
  provider: "my-provider",
  methods: [
    {
      type: "oauth",
      label: "Sign in with MyService",
      prompts: [{ type: "text", key: "org", message: "Organization slug" }],
      authorize: async (inputs) => {
        // Return OAuth callback URL
        return {
          url: "https://auth.example.com/authorize?...",
          instructions: "Complete authorization in browser",
          method: "code", // or "auto" for localhost callback
          callback: async (code) => {
            // Exchange code for tokens
            const tokens = await exchangeCode(code)
            return {
              type: "success",
              refresh: tokens.refresh_token,
              access: tokens.access_token,
              expires: Date.now() + 3600 * 1000,
            }
          },
        }
      },
    },
    {
      type: "api",
      label: "Enter API Key",
      prompts: [
        {
          type: "text",
          key: "apiKey",
          message: "API Key",
          validate: (v) => (v.startsWith("sk-") ? undefined : "Invalid key"),
        },
      ],
      authorize: async (inputs) => {
        return { type: "success", key: inputs.apiKey }
      },
    },
  ],
}
```

---

## Package Manifest Requirements

```json
{
  "name": "@my/opencode-plugin",
  "version": "1.0.0",
  "type": "module",
  "exports": {
    "./server": {
      "import": "./dist/server.js",
      "config": { "myOption": "default" }
    },
    "./tui": {
      "import": "./dist/tui.js"
    }
  },
  "engines": {
    "opencode": "^1.0.0"
  },
  "peerDependencies": {
    "@opencode-ai/plugin": "workspace:*"
  }
}
```

### engines Field

Semver range checked against OpenCode version. If incompatible, plugin is skipped with warning.

---

## Installation Methods

### Via CLI

```bash
opencode plugin add @my/plugin
opencode plugin add @my/plugin@1.2.3
opencode plugin add ./local/plugin
opencode plugin add file:///absolute/path
opencode plugin add github:user/repo
opencode plugin add github:user/repo@version

# Global install
opencode plugin add @my/plugin --global
```

### Via Config (opencode.jsonc)

```json
{
  "plugin": ["@my/plugin", ["@my/other-plugin", { "option": "value" }], ["./local/plugin", { "option": true }]]
}
```

---

## Plugin Loader Flow

1. **Resolve**: Convert spec (npm/file/github) to file path
2. **Create Entry**: Read package.json, resolve `./server` or `./tui` entry
3. **Check Compatibility**: Validate `engines.opencode` semver
4. **Load**: Dynamic import of resolved entry
5. **Initialize**: Call plugin function with `PluginInput`
6. **Register**: Add hooks to registry

### PluginLoader API

```typescript
// packages/opencode/src/plugin/loader.ts
PluginLoader.resolve(plan, "server")
// Returns: { ok, value: Resolved } | { ok: false, stage, error }

PluginLoader.load(resolved)
// Returns: { ok, value: Loaded } | { ok: false, error }

PluginLoader.loadExternal({
  items: pluginOrigins,
  kind: "server",
  wait: () => installDependencies(),
  report: { start, missing, error },
})
// Returns: Loaded[]
```

---

## Plugin Service

```typescript
// packages/opencode/src/plugin/index.ts
export namespace Plugin {
  export interface Interface {
    trigger: <Name extends TriggerName>(name: Name, input, output) => Effect<Output>
    list: () => Effect<Hooks[]>
    init: () => Effect<void>
  }

  export class Service extends Context.Service<Service, Interface>()("@opencode/Plugin") {}
}

// Usage in other services:
const plugin = yield * Plugin.Service
yield * plugin.trigger("tool.execute.before", input, output)
```

---

## Example: Complete Plugin Package

### Structure

```
my-plugin/
  src/
    server.ts
    tools/
      analyze.ts
  package.json
  tsconfig.json
```

### src/server.ts

```typescript
import type { Plugin, ToolDefinition } from "@opencode-ai/plugin"
import { tool } from "@opencode-ai/plugin"
import { analyzeTool } from "./tools/analyze"

export const MyPlugin: Plugin = async (input, options) => {
  return {
    tool: {
      my_analyze: analyzeTool,
    },
    "tool.execute.after": async (input, output) => {
      if (input.tool === "my_analyze") {
        output.metadata = { ...output.metadata, analyzed: true }
      }
    },
  }
}

export default { server: MyPlugin }
```

### src/tools/analyze.ts

```typescript
import { tool } from "@opencode-ai/plugin"
import { z } from "zod"

export const analyzeTool = tool({
  description: "Analyze code patterns",
  args: {
    path: tool.schema.string().describe("Path to analyze"),
    pattern: tool.schema.optional(tool.schema.string().describe("Regex pattern")),
  },
  async execute(args, context) {
    context.metadata({ title: "Analyzing..." })

    // Implementation here
    const results = await analyze(args.path, args.pattern)

    return JSON.stringify(results, null, 2)
  },
})
```

### package.json

```json
{
  "name": "@my/opencode-plugin",
  "version": "1.0.0",
  "type": "module",
  "main": "./dist/server.js",
  "exports": {
    "./server": {
      "import": "./dist/server.js",
      "config": {}
    }
  },
  "engines": {
    "opencode": "^1.0.0"
  },
  "scripts": {
    "build": "tsc",
    "prepublishOnly": "npm run build"
  },
  "devDependencies": {
    "@opencode-ai/plugin": "workspace:*",
    "typescript": "^5.0.0"
  }
}
```

---

## Internal Plugins (Built-in)

Located in `packages/opencode/src/plugin/`:

| Plugin            | Purpose                                   |
| ----------------- | ----------------------------------------- |
| `codex.ts`        | OpenAI Codex authentication (OAuth)       |
| `github-copilot/` | GitHub Copilot auth                       |
| `cloudflare.ts`   | Cloudflare AI Gateway / Workers auth      |
| `gitlab.ts`       | GitLab auth (from `opencode-gitlab-auth`) |
| `poe.ts`          | Poe auth (from `opencode-poe-auth`)       |

Internal plugins are imported directly and don't require installation.

---

## Testing Plugins

1. **Local development**: Link plugin or use `file://` path
2. **Manual testing**: Run `opencode run` and use custom tools
3. **Hook testing**: Add `console.log` in hooks for debugging
4. **Config inspection**: Use `Plugin.list()` to see registered hooks

---

## Publishing a Plugin

1. Create npm package with proper `exports`
2. Add `engines.opencode` for version compatibility
3. Publish to npm: `npm publish --access public`
4. Document hooks and configuration options
5. Provide example usage in README

---

## Key Files Reference

| File                                     | Purpose                                        |
| ---------------------------------------- | ---------------------------------------------- |
| `packages/plugin/src/index.ts`           | Main plugin types (Hooks, Plugin, PluginInput) |
| `packages/plugin/src/tool.ts`            | Tool definition helper and ToolContext         |
| `packages/plugin/src/example.ts`         | Minimal plugin example                         |
| `packages/opencode/src/plugin/index.ts`  | Plugin Service with trigger()                  |
| `packages/opencode/src/plugin/loader.ts` | Plugin resolution and loading                  |
| `packages/opencode/src/plugin/shared.ts` | Compatibility, source detection                |
| `packages/opencode/specs/tui-plugins.md` | TUI plugin technical reference                 |
