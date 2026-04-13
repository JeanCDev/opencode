import z from "zod"
import { Effect } from "effect"
import { Tool } from "./tool"
import { VectorMemory } from "@/memory/VectorMemory"

const Parameters = z.object({
  file: z.string().optional(),
})

export const IndexTool = Tool.define(
  "index",
  Effect.gen(function* () {
    const mem = yield* VectorMemory.Service

    return {
      description: "Index project files for semantic search",
      parameters: Parameters,
      execute: (params: z.infer<typeof Parameters>) =>
        Effect.gen(function* () {
          const enabled = yield* mem.enabled()
          if (!enabled) {
            throw new Error("Vector memory is not enabled. Set enableVectorMemory: true in config to enable.")
          }

          if (params.file) {
            yield* mem.indexFile(params.file)
            return {
              title: "Indexed File",
              metadata: {},
              output: `File ${params.file} indexed.`,
            }
          }
          yield* mem.indexProject()
          return {
            title: "Indexed Project",
            metadata: {},
            output: "Project indexed.",
          }
        }),
    }
  }),
)
