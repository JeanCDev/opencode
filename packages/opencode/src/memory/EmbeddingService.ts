import { Hash } from "@/util/hash"
import { Context, Effect, Layer } from "effect"

const DIMS = 256

function local(text: string) {
  const vec = new Float32Array(DIMS)
  const words = text.toLowerCase().match(/[a-z0-9_./:-]+/g) ?? []

  for (let i = 0; i < words.length; i++) {
    const cur = words[i]
    const next = words[i + 1]
    for (const item of next ? [cur, `${cur}:${next}`] : [cur]) {
      const hex = Hash.fast(item)
      const pos = Number.parseInt(hex.slice(0, 8), 16) % DIMS
      const sign = Number.parseInt(hex.slice(8, 10), 16) % 2 === 0 ? 1 : -1
      vec[pos] += sign * (item.includes(":") ? 1.5 : 1)
    }
  }

  const norm = Math.hypot(...vec)
  if (norm === 0) {
    vec[0] = 1
    return vec
  }
  for (let i = 0; i < vec.length; i++) vec[i] /= norm
  return vec
}

export namespace EmbeddingService {
  export type Provider = {
    name: string
    dims: number
    localFirst: boolean
    embed: (text: string) => Promise<Float32Array> | Float32Array
  }

  export interface Interface {
    readonly dims: () => Effect.Effect<number>
    readonly provider: () => Effect.Effect<Pick<Provider, "name" | "dims" | "localFirst">>
    readonly embed: (text: string) => Effect.Effect<Float32Array>
    readonly embedMany: (list: string[]) => Effect.Effect<Float32Array[]>
  }

  export class Service extends Context.Service<Service, Interface>()("@opencode/EmbeddingService") {}

  export function make(src: Provider = { name: "local-hash", dims: DIMS, localFirst: true, embed: local }): Interface {
    const cache = new Map<string, Float32Array>()

    const embed = Effect.fn("EmbeddingService.embed")(function* (text: string) {
      const key = Hash.fast(text)
      const hit = cache.get(key)
      if (hit) return Float32Array.from(hit)
      const vec = yield* Effect.promise(() => Promise.resolve(src.embed(text)))
      cache.set(key, vec)
      return Float32Array.from(vec)
    })

    return {
      dims: () => Effect.succeed(src.dims),
      provider: () => Effect.succeed({ name: src.name, dims: src.dims, localFirst: src.localFirst }),
      embed,
      embedMany: Effect.fn("EmbeddingService.embedMany")(function* (list: string[]) {
        return yield* Effect.forEach(list, embed, { concurrency: 8 })
      }),
    }
  }

  export const layer = Layer.succeed(Service, make())
  export const defaultLayer = layer
}
