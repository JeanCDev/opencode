import path from "path"
import { describe, expect, test } from "bun:test"
import { tmpdir } from "../fixture/fixture"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionPrompt } from "../../src/session/prompt"
import { MessageV2 } from "../../src/session/message-v2"
import { VectorMemory } from "../../src/memory/VectorMemory"
import { Filesystem } from "../../src/util/filesystem"

describe("vector memory", () => {
  test("prioritizes plugin system knowledge for plugin queries", async () => {
    await using tmp = await tmpdir({
      git: true,
      config: {
        vectorMemory: {
          enableVectorMemory: true,
          maxContextItems: 3,
        },
      },
      init: async (dir) => {
        await Filesystem.write(path.join(dir, "README.md"), "# App\n\nProject architecture overview.")
        await Filesystem.write(path.join(dir, "AGENTS.md"), "# Agents\n\nAlways read the plugin guide.")
        await Filesystem.write(
          path.join(dir, "PLANS", "plugin-implementation.md"),
          "# Plugin Guide\n\nPlugin extension integration checklist.",
        )
        await Filesystem.write(path.join(dir, "packages", "demo", "src", "index.ts"), "export function demo() { return 'ok' }")
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const hits = await VectorMemory.searchRelevant("create a plugin extension integration", 3)
        expect(hits.length).toBeGreaterThan(0)
        expect(hits[0]?.type).toBe("plugin-system")
        expect(hits[0]?.path?.replaceAll("\\", "/")).toContain("PLANS/plugin-implementation.md")
      },
    })
  })

  test("injects retrieved context into prompt text", async () => {
    await using tmp = await tmpdir({
      git: true,
      config: {
        vectorMemory: {
          enableVectorMemory: true,
          maxContextItems: 2,
        },
        agent: {
          build: {
            model: "openai/gpt-5.2",
          },
        },
      },
      init: async (dir) => {
        await Filesystem.write(path.join(dir, "README.md"), "# App\n\nArchitecture notes.")
        await Filesystem.write(path.join(dir, "AGENTS.md"), "# Agents\n\nPrefer the plugin guide for plugin work.")
        await Filesystem.write(
          path.join(dir, "PLANS", "plugin-implementation.md"),
          "# Plugin Guide\n\nPlugin extension integration checklist.",
        )
      },
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        const msg = await SessionPrompt.prompt({
          sessionID: session.id,
          agent: "build",
          noReply: true,
          parts: [{ type: "text", text: "Create a plugin extension for this repo" }],
        })

        const stored = MessageV2.get({ sessionID: session.id, messageID: msg.info.id })
        const text = stored.parts.find((part) => part.type === "text" && !part.synthetic)
        expect(text?.type).toBe("text")
        if (text?.type === "text") {
          expect(text.text).toContain("[CONTEXT]")
          expect(text.text).toContain("[USER PROMPT]")
          expect(text.text).toContain("plugin-implementation.md")
        }
      },
    })
  })
})
