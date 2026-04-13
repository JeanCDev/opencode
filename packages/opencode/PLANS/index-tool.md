# Implementação: Ferramenta de Indexação `/index`

## Visão Geral

Criar uma tool `/index` que permite ao usuário indexar manualmente os arquivos do projeto no VectorMemory, complementar a indexação automática.

## Configuração

Já existe configuração parcial em `src/config/config.ts:1060-1074`:

```ts
vectorMemory: z.object({
  enableVectorMemory: z.boolean().optional(),
  autoIndex: z.boolean().optional(), // <- já existe
  maxContextItems: z.number().optional(),
}).optional()
```

Adicionaropções:

```ts
vectorMemory: z.object({
  enableVectorMemory: z.boolean().optional(),
  autoIndex: z.boolean().optional(),
  maxContextItems: z.number().optional(),
  indexOnStartup: z.boolean().optional(), // indexa ao iniciar sessão
  excludePatterns: z.array(z.string()).optional(), // padrões glob a excluir
  includeExtensions: z.array(z.string()).optional(), // extensões a indexar
}).optional()
```

## Tool `/index`

Criar `src/tool/index.ts`:

```ts
import z from "zod"
import { Effect, Layer } from "effect"
import { Tool } from "./tool"
import { VectorMemory } from "@/memory/VectorMemory"
import { Config } from "@/config/config"
import { AppFileSystem } from "@/storage/app-fs"

const args = z.object({
  mode: z.enum(["project", "file", "status", "clear"]).default("project"),
  path: z.string().optional(),
  force: z.boolean().default(false),
})

export const indexTool = Tool.define(
  "index",
  Effect.gen(function* () {
    const mem = yield* VectorMemory.Service
    const cfg = yield* Config.Service

    return {
      description: "Index project files for semantic search",
      parameters: args,
      execute: async (args, ctx) => {
        const info = yield * cfg.get()

        switch (args.mode) {
          case "status": {
            const enabled = yield * mem.enabled()
            return {
              title: "Vector Memory Status",
              metadata: {},
              output: enabled
                ? "Vector memory is enabled"
                : "Vector memory is disabled. Set enableVectorMemory: true in config.",
            }
          }
          case "project": {
            await mem.indexProject()
            return {
              title: "Indexed Project",
              metadata: {},
              output: "Project files indexed successfully.",
            }
          }
          case "file": {
            if (!args.path) throw new Error("pathrequired for file mode")
            await mem.indexFile(args.path)
            return {
              title: "Indexed File",
              metadata: {},
              output: `File ${args.path} indexed.`,
            }
          }
          case "clear": {
            // implementar clear no VectorMemory
            return {
              title: "Cleared Index",
              metadata: {},
              output: "Memory index cleared.",
            }
          }
        }
      },
    }
  }),
)
```

## Alterações no VectorMemory

Em `src/memory/VectorMemory.ts`, adicionar:

```ts
interface Interface {
  // ... existente
  readonly clearIndex: () => Effect.Effect<void>
}
```

Implementar `clearIndex`:

```ts
const clearIndex = Effect.fn("VectorMemory.clearIndex")(function* () {
  const s = yield* state
  if (!s.db) return
  s.db.exec("delete from memory")
})
```

## Registro

Adicionar em `src/tool/registry.ts`:

```ts
import { indexTool } from "./index"

export const tools = [
  // ... outros
  indexTool,
] as const
```

## Versão Mínima

Apenas a tool, sem alterações no config ou VectorMemory:

### Tool `/index` (mínima)

Criar `src/tool/index.ts`:

```ts
import z from "zod"
import { Effect } from "effect"
import { Tool } from "./tool"
import { VectorMemory } from "@/memory/VectorMemory"

export const indexTool = Tool.define(
  "index",
  Effect.gen(function* () {
    const mem = yield* VectorMemory.Service

    return {
      description: "Index project files for semantic search",
      parameters: z.object({
        file: z.string().optional(), // arquivo específico
      }),
      execute: async (args) => {
        if (args.file) {
          await mem.indexFile(args.file)
          return {
            title: "Indexed File",
            metadata: {},
            output: `File ${args.file} indexed.`,
          }
        }
        await mem.indexProject()
        return {
          title: "Indexed Project",
          metadata: {},
          output: "Project indexed.",
        }
      },
    }
  }),
)
```

**Registro**: adicionar em `src/tool/registry.ts`

**Uso mínimo**:

```
/index           # indexa projeto
/index file foo.ts  # indexa arquivo
```

## Uso

```
/index           # indexa projeto inteiro
/index file foo.ts  # indexa arquivo específico
/index status    # mostra status
/index clear    # limpa índice
```
