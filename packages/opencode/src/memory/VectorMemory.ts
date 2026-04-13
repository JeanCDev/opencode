import path from "path"
import { init } from "#db"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { Global } from "@/global"
import { Hash } from "@/util/hash"
import { Log } from "@/util/log"
import { AppFileSystem } from "@/filesystem"
import type { MessageV2 } from "@/session/message-v2"
import { InstanceState } from "@/effect/instance-state"
import { makeRuntime } from "@/effect/run-service"
import { chunkContent } from "./chunk"
import { EmbeddingService } from "./EmbeddingService"
import { Context, Effect, Layer, Option } from "effect"

const log = Log.create({ service: "vector-memory" })
const WAIT = 30_000

type Row = {
  id: string
  type: string
  content: string
  vector: Uint8Array | Buffer | ArrayBuffer
  hash: string
  created_at: string
  path?: string | null
  source?: string | null
  tag?: string | null
}

type Hit = Omit<Row, "vector"> & { score: number }

type State = {
  db?: any
  file: string
  ready: boolean
  sync?: Promise<void>
  last: number
}

function cfg(cfg: Config.Info) {
  const mem = cfg.vectorMemory
  return {
    on: mem?.enableVectorMemory === true,
    auto: mem?.autoIndex !== false,
    max: mem?.maxContextItems ?? 5,
  }
}

function score(a: Float32Array, b: Float32Array) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += (a[i] ?? 0) * (b[i] ?? 0)
  return sum
}

function blob(vec: Float32Array) {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength)
}

function vec(buf: Row["vector"]) {
  const raw = buf instanceof ArrayBuffer ? Buffer.from(buf) : Buffer.from(buf)
  const data = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
  return new Float32Array(data)
}

function clean(text: string) {
  return text.replace(/\0/g, "").trim()
}

function skip(file: string) {
  const rel = path.relative(Instance.worktree, file).replaceAll("\\", "/")
  if (!rel || rel.startsWith("..")) return true
  return ["/.git/", "/node_modules/", "/dist/", "/coverage/", "/.turbo/", "/.next/", "/build/", "/out/"].some((item) =>
    `/${rel}/`.includes(item),
  )
}

function kind(file: string) {
  const base = path.basename(file).toLowerCase()
  const ext = path.extname(file).toLowerCase()
  if (base === "plugin-implementation.md") return { type: "plugin-system", tag: "plugin-system" }
  if (base === "readme.md" || base === "agents.md") return { type: "file", tag: "architecture" }
  if (ext === ".md" || ext === ".mdx") return { type: "file", tag: undefined }
  return { type: "code", tag: undefined }
}

function fmt(item: Hit) {
  const src = item.path ? path.relative(Instance.worktree, item.path).replaceAll("\\", "/") : (item.source ?? item.type)
  const txt = item.content.replace(/\s+/g, " ").trim().slice(0, 280)
  return `${src}: ${txt}`
}

async function loadVec(db: any) {
  const file = process.env["OPENCODE_SQLITE_VEC_PATH"]
  if (!file || typeof db.loadExtension !== "function") return false
  try {
    db.loadExtension(file)
    return true
  } catch (err) {
    log.warn("failed to load sqlite-vec extension", { file, error: err })
    return false
  }
}

export namespace VectorMemory {
  export type Entry = Hit

  export type Action = {
    type: "autoprompt" | "code" | "plugin-system" | "file"
    content: string
    source?: string
    path?: string
    tag?: string
  }

  export interface Interface {
    readonly enabled: () => Effect.Effect<boolean>
    readonly indexProject: () => Effect.Effect<void>
    readonly onAgentAction: (data: Action) => Effect.Effect<void>
    readonly searchRelevant: (query: string, k?: number) => Effect.Effect<Entry[]>
    readonly augmentPrompt: (prompt: string) => Effect.Effect<string>
    readonly capture: (msg: MessageV2.WithParts) => Effect.Effect<void>
    readonly indexFile: (file: string) => Effect.Effect<void>
  }

  export class Service extends Context.Service<Service, Interface>()("@opencode/VectorMemory") {}

  export const layer: Layer.Layer<Service, never, Config.Service | AppFileSystem.Service | EmbeddingService.Service> =
    Layer.effect(
      Service,
      Effect.gen(function* () {
        const conf = yield* Config.Service
        const fs = yield* AppFileSystem.Service
        const emb = yield* EmbeddingService.Service

        const state = yield* InstanceState.make<State>(
          Effect.fn("VectorMemory.state")(function* () {
            const id = Hash.fast(`${Instance.project.id}:${Instance.worktree}`)
            return {
              file: path.join(Global.Path.data, "memory", `${id}.db`),
              ready: false,
              last: 0,
            }
          }),
        )

        const run = (sql: any, vals: unknown[] = []) => sql.run(...vals)
        const all = <T>(sql: any, vals: unknown[] = []) => sql.all(...vals) as T[]

        const db = Effect.fn("VectorMemory.db")(function* (seed = true) {
          const info = yield* conf.get()
          if (!cfg(info).on) return

          const s = yield* InstanceState.get(state)
          if (!s.db) {
            yield* fs.ensureDir(path.dirname(s.file)).pipe(Effect.orDie)
            s.db = init(s.file).$client
          }
          if (!s.ready) {
            yield* Effect.promise(() => loadVec(s.db))
            s.db.exec(`
              create table if not exists memory (
                id text primary key,
                type text not null,
                content text not null,
                vector blob not null,
                hash text not null unique,
                created_at text not null,
                source text,
                path text,
                tag text
              );
              create index if not exists memory_type_idx on memory(type);
              create index if not exists memory_path_idx on memory(path);
              create index if not exists memory_created_idx on memory(created_at desc);
            `)
            s.ready = true
          }

          if (!seed) return s.db
          const row = s.db.prepare("select count(*) as count from memory").get() as { count: number }
          if (row.count === 0) {
            yield* indexProject()
            return s.db
          }

          if (cfg(info).auto && Date.now() - s.last > WAIT) {
            if (!s.sync) {
              s.sync = Effect.runPromise(indexProject()).finally(() => {
                s.sync = undefined
              })
            }
            yield* Effect.promise(() => s.sync!)
          }
          return s.db
        })

        const store = Effect.fn("VectorMemory.store")(function* (
          rows: Array<Omit<Row, "id" | "hash" | "created_at" | "vector"> & { vector: Float32Array }>,
          file?: string,
        ) {
          const raw = yield* db(false)
          if (!raw || rows.length === 0) return

          const sql = raw.prepare(
            `
              insert or replace into memory (
                id, type, content, vector, hash, created_at, source, path, tag
              ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
          )

          raw.exec("begin")
          try {
            if (file) run(raw.prepare("delete from memory where path = ?"), [file])
            for (const item of rows) {
              const hash = Hash.fast(
                [item.type, item.path ?? "", item.source ?? "", item.tag ?? "", item.content].join("\n"),
              )
              run(sql, [
                hash,
                item.type,
                item.content,
                blob(item.vector),
                hash,
                new Date().toISOString(),
                item.source ?? null,
                item.path ?? null,
                item.tag ?? null,
              ])
            }
            raw.exec("commit")
          } catch (err) {
            raw.exec("rollback")
            throw err
          }
        })

        const seed = Effect.fn("VectorMemory.seedFile")(function* (file: string) {
          if (skip(file)) return
          const info = yield* fs.stat(file).pipe(Effect.option)
          if (Option.isNone(info)) return
          const stat = info.value
          const size = Number(stat.size)
          if (!Number.isFinite(size) || size > 262_144) return

          const txt = clean(yield* fs.readFileString(file).pipe(Effect.catch(() => Effect.succeed(""))))
          if (!txt || txt.includes("\0")) return

          const meta = kind(file)
          const rel = path.relative(Instance.worktree, file).replaceAll("\\", "/")
          const list = chunkContent(txt, file).map((item) => ({
            type: meta.type,
            tag: meta.tag,
            path: file,
            source: rel,
            content: item,
          }))
          const vecs = yield* emb.embedMany(list.map((item) => item.content))
          yield* store(
            list.map((item, i) => ({ ...item, vector: vecs[i] })),
            file,
          )
        })

        const scan = Effect.fn("VectorMemory.scan")(function* () {
          const base = Instance.worktree
          const files = new Set<string>([
            path.join(base, "README.md"),
            path.join(base, "AGENTS.md"),
            path.join(base, "PLANS", "plugin-implementation.md"),
          ])

          const more = yield* fs.glob("**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts,md,mdx,json}", {
            cwd: base,
            absolute: true,
            dot: true,
          })
          more.forEach((item) => files.add(item))

          yield* Effect.forEach(Array.from(files), seed, { concurrency: 8, discard: true })
          const s = yield* InstanceState.get(state)
          s.last = Date.now()
        })

        const indexProject = Effect.fn("VectorMemory.indexProject")(function* () {
          const info = yield* conf.get()
          if (!cfg(info).on) return
          yield* db(false)
          yield* scan()
        })

        const indexFile = Effect.fn("VectorMemory.indexFile")(function* (file: string) {
          const info = yield* conf.get()
          if (!cfg(info).on) return
          yield* db(false)
          yield* seed(file)
        })

        const onAgentAction = Effect.fn("VectorMemory.onAgentAction")(function* (data: Action) {
          const info = yield* conf.get()
          const opt = cfg(info)
          if (!opt.on || !opt.auto) return
          const raw = yield* db(false)
          if (!raw) return

          const txt = clean(data.content)
          if (!txt) return

          const file = data.path ?? (data.type === "code" ? "note.ts" : "note.md")
          const list = chunkContent(txt, file).map((item) => ({
            type: data.type,
            tag: data.tag,
            source: data.source,
            path: data.path,
            content: item,
          }))
          const vecs = yield* emb.embedMany(list.map((item) => item.content))
          yield* store(
            list.map((item, i) => ({ ...item, vector: vecs[i] })),
            data.path,
          )
        })

        const searchRelevant = Effect.fn("VectorMemory.searchRelevant")(function* (query: string, k = 5) {
          const info = yield* conf.get()
          const opt = cfg(info)
          if (!opt.on) return []

          const raw = yield* db()
          if (!raw) return []

          const rows = all<Row>(
            raw.prepare("select id, type, content, vector, hash, created_at, path, source, tag from memory"),
          )
          if (!rows.length) return []

          const q = yield* emb.embed(query)
          const boost = /\b(plugin|extension|integration)\b/i.test(query)

          return rows
            .map((item) => ({
              ...item,
              score: score(q, vec(item.vector)) + (boost && item.type === "plugin-system" ? 0.35 : 0),
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, Math.max(1, k))
        })

        const augmentPrompt = Effect.fn("VectorMemory.augmentPrompt")(function* (prompt: string) {
          const info = yield* conf.get()
          const opt = cfg(info)
          if (!opt.on) return prompt
          const hits = yield* searchRelevant(prompt, opt.max)
          if (!hits.length) return prompt
          return [`[CONTEXT]`, ...hits.map((item) => `- ${fmt(item)}`), "", `[USER PROMPT]`, prompt].join("\n")
        })

        const capture = Effect.fn("VectorMemory.capture")(function* (msg: MessageV2.WithParts) {
          const text = msg.parts
            .flatMap((part) => {
              if (part.type === "text") return [part.text]
              if (part.type === "tool" && part.state.status === "completed" && part.state.output) {
                return [part.state.output]
              }
              return []
            })
            .map(clean)
            .filter(Boolean)
          if (!text.length) return

          yield* onAgentAction({
            type: text.some((item) => item.includes("```")) ? "code" : "autoprompt",
            content: text.join("\n\n"),
            source: `session:${msg.info.sessionID}`,
          })
        })

        const enabled = Effect.fn("VectorMemory.enabled")(function* () {
          return cfg(yield* conf.get()).on
        })

        return Service.of({
          enabled,
          indexProject,
          onAgentAction,
          searchRelevant,
          augmentPrompt,
          capture,
          indexFile,
        })
      }),
    )

  export const defaultLayer = layer.pipe(
    Layer.provide(Config.defaultLayer),
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(EmbeddingService.defaultLayer),
  )

  const { runPromise } = makeRuntime(Service, defaultLayer)

  export async function searchRelevant(query: string, k = 5) {
    return runPromise((svc) => svc.searchRelevant(query, k))
  }

  export async function augmentPrompt(prompt: string) {
    return runPromise((svc) => svc.augmentPrompt(prompt))
  }

  export async function onAgentAction(data: Action) {
    return runPromise((svc) => svc.onAgentAction(data))
  }

  export async function indexProject() {
    return runPromise((svc) => svc.indexProject())
  }

  export async function indexFile(file: string) {
    return runPromise((svc) => svc.indexFile(file))
  }
}
