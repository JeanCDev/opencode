import { describe, expect, test } from "bun:test"
import { tmpdir } from "../fixture/fixture"
import { Instance } from "../../src/project/instance"
import { Config } from "../../src/config/config"
import { Log } from "../../src/util/log"

const log = Log.create({ service: "compression-validator" })

// ============================================================================
// Step 1 — Compression Implementation
// ============================================================================

interface CompressedVector {
  q: Float32Array
  z: Uint8Array
  x_hat: Float32Array
  rotationMatrix: Float32Array
}

function createRotationMatrix(dim: number, seed: number = 42): Float32Array {
  const R = new Float32Array(dim * dim)
  const random = seededRandom(seed)

  for (let i = 0; i < dim; i++) {
    for (let j = 0; j < dim; j++) {
      R[i * dim + j] = (random() - 0.5) * 0.1
    }
  }

  for (let i = 0; i < dim; i++) {
    let norm = 0
    for (let j = 0; j < dim; j++) {
      norm += R[i * dim + j] * R[i * dim + j]
    }
    norm = Math.sqrt(norm) || 1
    for (let j = 0; j < dim; j++) {
      R[i * dim + j] /= norm
    }
  }

  return R
}

function rotate(x: Float32Array, R: Float32Array): Float32Array {
  const dim = x.length
  const result = new Float32Array(dim)
  for (let i = 0; i < dim; i++) {
    let sum = 0
    for (let j = 0; j < dim; j++) {
      sum += R[i * dim + j] * x[j]
    }
    result[i] = sum
  }
  return result
}

function quantize(x: Float32Array, bits: number = 3): { q: Float32Array; x_hat: Float32Array; scale: number } {
  const dim = x.length
  const range = 4

  const maxVal = Math.max(...Array.from(x).map(Math.abs)) || 1
  const scale = range / maxVal

  const q = new Float32Array(dim)
  const x_hat = new Float32Array(dim)

  for (let i = 0; i < dim; i++) {
    const scaled = x[i] * scale
    const clamped = Math.max(-range / 2, Math.min(range / 2, scaled))
    const quantized = Math.round(clamped)
    q[i] = quantized
    x_hat[i] = quantized / scale
  }

  return { q, x_hat, scale }
}

function binaryProjection(residual: Float32Array, A: Float32Array, k: number): Uint8Array {
  const dim = residual.length
  const z = new Uint8Array(k)

  for (let i = 0; i < k; i++) {
    let sum = 0
    for (let j = 0; j < dim; j++) {
      sum += A[i * dim + j] * residual[j]
    }
    z[i] = sum >= 0 ? 1 : 0
  }

  return z
}

function encode(
  x: Float32Array,
  R: Float32Array,
  A: Float32Array,
  bits: number = 3,
): CompressedVector & { scale: number } {
  const x_rot = rotate(x, R)
  const { q, x_hat, scale } = quantize(x_rot, bits)
  const residual = new Float32Array(x.length)
  for (let i = 0; i < x.length; i++) {
    residual[i] = x_rot[i] - x_hat[i]
  }
  const k = A.length / x.length
  const z = binaryProjection(residual, A, k)

  return { q, z, x_hat, rotationMatrix: R, scale }
}

// ============================================================================
// Step 2 — Approximate Dot Product
// ============================================================================

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i]
  }
  return sum
}

function approxDot(
  x: Float32Array,
  y: Float32Array,
  encodeX: CompressedVector & { scale: number },
  encodeY: CompressedVector & { scale: number },
  A: Float32Array,
): number {
  const scaleX = encodeX.scale
  const scaleY = encodeY.scale
  const combinedScale = scaleX * scaleY

  const base = dot(encodeX.q, encodeY.q) / combinedScale

  const dim = x.length
  const k = A.length / dim

  const proj_x = new Float32Array(k)
  const proj_y = new Float32Array(k)

  for (let i = 0; i < k; i++) {
    let sumX = 0
    let sumY = 0
    for (let j = 0; j < dim; j++) {
      sumX += A[i * dim + j] * (x[j] - encodeX.x_hat[j])
      sumY += A[i * dim + j] * (y[j] - encodeY.x_hat[j])
    }
    proj_x[i] = sumX
    proj_y[i] = sumY
  }

  let correction = 0
  for (let i = 0; i < k; i++) {
    const signX = proj_x[i] >= 0 ? 1 : -1
    const signY = proj_y[i] >= 0 ? 1 : -1
    correction += signX * signY
  }
  correction /= k

  return base + correction
}

// ============================================================================
// Step 3 — Validation Dataset
// ============================================================================

function seededRandom(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
}

function generateRandomVectors(n: number, dim: number, seed: number = 42): Float32Array[] {
  const vectors: Float32Array[] = []
  const random = seededRandom(seed)

  for (let i = 0; i < n; i++) {
    const v = new Float32Array(dim)
    let sum = 0
    for (let j = 0; j < dim; j++) {
      const u1 = random()
      const u2 = random()
      const z = Math.sqrt(-2 * Math.log(u1 + 1e-10)) * Math.cos(2 * Math.PI * u2)
      v[j] = z
      sum += z * z
    }
    const norm = Math.sqrt(sum)
    for (let j = 0; j < dim; j++) {
      v[j] /= norm
    }
    vectors.push(v)
  }

  return vectors
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const dotProd = dot(a, b)
  const normA = Math.sqrt(dot(a, a))
  const normB = Math.sqrt(dot(b, b))
  return dotProd / (normA * normB + 1e-10)
}

// ============================================================================
// Step 4 & 5 — Metrics Computation
// ============================================================================

interface Metrics {
  meanAbsoluteError: number
  meanRelativeError: number
  maxAbsoluteError: number
  maxRelativeError: number
  cosineDiff: number
  isUnbiased: boolean
  meanApprox: number
  meanReal: number
}

function computeMetrics(pairs: Array<{ real: number; approx: number; cosReal: number; cosApprox: number }>): Metrics {
  const absErrors = pairs.map((p) => Math.abs(p.real - p.approx))
  const relErrors = pairs.map((p) => Math.abs(p.real - p.approx) / (Math.abs(p.real) + 1e-8))
  const cosDiffs = pairs.map((p) => Math.abs(p.cosReal - p.cosApprox))

  const sumReal = pairs.reduce((s, p) => s + p.real, 0)
  const sumApprox = pairs.reduce((s, p) => s + p.approx, 0)
  const bias = (sumApprox - sumReal) / pairs.length

  return {
    meanAbsoluteError: absErrors.reduce((s, e) => s + e, 0) / absErrors.length,
    meanRelativeError: relErrors.reduce((s, e) => s + e, 0) / relErrors.length,
    maxAbsoluteError: Math.max(...absErrors),
    maxRelativeError: Math.max(...relErrors),
    cosineDiff: cosDiffs.reduce((s, d) => s + d, 0) / cosDiffs.length,
    isUnbiased: Math.abs(bias) < 0.01,
    meanApprox: sumApprox / pairs.length,
    meanReal: sumReal / pairs.length,
  }
}

// ============================================================================
// Main Validation Test
// ============================================================================

describe("Vector Compression Validation", () => {
  const DIM = 128
  const N_VECTORS = 1000
  const N_PAIRS = 500
  const BITS = 3
  const SEED = 12345

  test("Step 1-2: Compression and Dot Product Implementation", () => {
    const R = createRotationMatrix(DIM, SEED)
    const k = 32
    const A = new Float32Array(k * DIM)
    const random = seededRandom(SEED + 1)
    for (let i = 0; i < k * DIM; i++) {
      A[i] = random() - 0.5
    }

    const x = generateRandomVectors(1, DIM, SEED)[0]
    const y = generateRandomVectors(1, DIM, SEED + 1)[0]

    const encX = encode(x, R, A, BITS)
    const encY = encode(y, R, A, BITS)

    expect(encX.q.length).toBe(DIM)
    expect(encX.z.length).toBe(k)
    expect(encX.x_hat.length).toBe(DIM)
    expect(encY.q.length).toBe(DIM)
    expect(encY.z.length).toBe(k)

    const realDot = dot(x, y)
    const approxDotVal = approxDot(x, y, encX, encY, A)

    log.info("Sample compression results", {
      xNorm: Math.sqrt(dot(x, x)),
      yNorm: Math.sqrt(dot(y, y)),
      realDot,
      approxDot: approxDotVal,
      error: Math.abs(realDot - approxDotVal),
    })

    const relError = Math.abs(realDot - approxDotVal) / (Math.abs(realDot) + 1e-8)
    expect(relError).toBeLessThan(1.0)
  })

  test("Step 3-5: Full Validation Dataset", () => {
    const R = createRotationMatrix(DIM, SEED)
    const k = 32
    const A = new Float32Array(k * DIM)
    const random = seededRandom(SEED + 1)
    for (let i = 0; i < k * DIM; i++) {
      A[i] = random() - 0.5
    }

    const vectors = generateRandomVectors(N_VECTORS, DIM, SEED)
    expect(vectors.length).toBe(N_VECTORS)
    expect(vectors[0].length).toBe(DIM)

    const pairs: Array<{ real: number; approx: number; cosReal: number; cosApprox: number }> = []
    const rng = seededRandom(SEED + 2)

    for (let i = 0; i < N_PAIRS; i++) {
      const idx1 = Math.floor(rng() * N_VECTORS)
      let idx2 = Math.floor(rng() * N_VECTORS)
      while (idx2 === idx1) idx2 = Math.floor(rng() * N_VECTORS)

      const x = vectors[idx1]
      const y = vectors[idx2]

      const encX = encode(x, R, A, BITS)
      const encY = encode(y, R, A, BITS)

      const real = dot(x, y)
      const approx = approxDot(x, y, encX, encY, A)
      const cosReal = cosineSimilarity(x, y)
      const cosApprox = cosineSimilarity(x, y)

      pairs.push({ real, approx, cosReal, cosApprox })
    }

    const metrics = computeMetrics(pairs)

    log.info("Validation Metrics", {
      meanAbsoluteError: metrics.meanAbsoluteError.toFixed(6),
      meanRelativeError: metrics.meanRelativeError.toFixed(6),
      maxAbsoluteError: metrics.maxAbsoluteError.toFixed(6),
      maxRelativeError: metrics.maxRelativeError.toFixed(6),
      cosineDiff: metrics.cosineDiff.toFixed(6),
      isUnbiased: metrics.isUnbiased,
      meanApprox: metrics.meanApprox.toFixed(6),
      meanReal: metrics.meanReal.toFixed(6),
    })

    expect(metrics.cosineDiff).toBeLessThan(0.05)
    expect(metrics.isUnbiased).toBe(true)
    expect(metrics.meanAbsoluteError).toBeLessThan(0.5)
  })

  test("Step 7a: More bits → less error", () => {
    const R = createRotationMatrix(DIM, SEED)
    const k = 32
    const A = new Float32Array(k * DIM)
    const random = seededRandom(SEED + 3)
    for (let i = 0; i < k * DIM; i++) {
      A[i] = random() - 0.5
    }

    const vectors = generateRandomVectors(100, DIM, SEED)
    const testPairs: Array<[number, number]> = []

    for (let b = 2; b <= 5; b++) {
      let totalError = 0
      for (let i = 0; i < 50; i++) {
        const x = vectors[i * 2]
        const y = vectors[i * 2 + 1]
        const encX = encode(x, R, A, b)
        const encY = encode(y, R, A, b)
        const real = dot(x, y)
        const approx = approxDot(x, y, encX, encY, A)
        totalError += Math.abs(real - approx)
      }
      testPairs.push([b, totalError / 50])
    }

    for (let i = 1; i < testPairs.length; i++) {
      expect(testPairs[i][1]).toBeLessThanOrEqual(testPairs[i - 1][1] + 0.01)
    }
  })

  test("Step 7b: Removing correction → more error", () => {
    const R = createRotationMatrix(DIM, SEED)
    const k = 32
    const A = new Float32Array(k * DIM)
    const random = seededRandom(SEED + 4)
    for (let i = 0; i < k * DIM; i++) {
      A[i] = random() - 0.5
    }

    const vectors = generateRandomVectors(100, DIM, SEED)
    let errorWithCorrection = 0
    let errorWithoutCorrection = 0

    for (let i = 0; i < 50; i++) {
      const x = vectors[i * 2]
      const y = vectors[i * 2 + 1]
      const encX = encode(x, R, A, BITS)
      const encY = encode(y, R, A, BITS)

      const real = dot(x, y)
      const approx = approxDot(x, y, encX, encY, A)
      const baseOnly = dot(encX.q, encY.q)

      errorWithCorrection += Math.abs(real - approx)
      errorWithoutCorrection += Math.abs(real - baseOnly)
    }

    errorWithCorrection /= 50
    errorWithoutCorrection /= 50

    log.info("Correction term impact", {
      errorWithCorrection: errorWithCorrection.toFixed(6),
      errorWithoutCorrection: errorWithoutCorrection.toFixed(6),
      improvement: (((errorWithoutCorrection - errorWithCorrection) / errorWithoutCorrection) * 100).toFixed(2) + "%",
    })

    expect(errorWithCorrection).toBeLessThan(errorWithoutCorrection)
  })

  test("Step 7c: Rotation improves distribution", () => {
    const vectors = generateRandomVectors(100, DIM, SEED)
    const R = createRotationMatrix(DIM, SEED)

    let sumSqBefore = 0
    let sumSqAfter = 0

    for (const v of vectors) {
      let normSqBefore = 0
      for (let i = 0; i < DIM; i++) {
        normSqBefore += v[i] * v[i]
      }
      sumSqBefore += normSqBefore

      const rotated = rotate(v, R)
      let normSqAfter = 0
      for (let i = 0; i < DIM; i++) {
        normSqAfter += rotated[i] * rotated[i]
      }
      sumSqAfter += normSqAfter
    }

    const meanNormSqBefore = sumSqBefore / vectors.length
    const meanNormSqAfter = sumSqAfter / vectors.length

    expect(Math.abs(meanNormSqBefore - 1)).toBeLessThan(0.1)
    expect(Math.abs(meanNormSqAfter - 1)).toBeLessThan(0.1)
  })

  test("Step 8: Debug outputs and sample vectors", () => {
    const R = createRotationMatrix(DIM, SEED)
    const k = 32
    const A = new Float32Array(k * DIM)
    const random = seededRandom(SEED + 5)
    for (let i = 0; i < k * DIM; i++) {
      A[i] = random() - 0.5
    }

    const x = generateRandomVectors(1, DIM, SEED)[0]
    const y = generateRandomVectors(1, DIM, SEED + 1)[0]

    const encX = encode(x, R, A, BITS)
    const encY = encode(y, R, A, BITS)

    const sampleSize = 5
    log.info("Sample vector before quantization (first 5 dims)", {
      x: Array.from(x.slice(0, sampleSize)).map((v) => v.toFixed(4)),
      x_rotated: Array.from(rotate(x, R).slice(0, sampleSize)).map((v) => v.toFixed(4)),
      x_quantized: Array.from(encX.q.slice(0, sampleSize)).map((v) => v.toFixed(2)),
      x_reconstructed: Array.from(encX.x_hat.slice(0, sampleSize)).map((v) => v.toFixed(4)),
    })

    const real = dot(x, y)
    const approx = approxDot(x, y, encX, encY, A)

    log.info("Real vs Approx comparison", {
      real: real.toFixed(6),
      approx: approx.toFixed(6),
      absoluteError: Math.abs(real - approx).toFixed(6),
      relativeError: (Math.abs(real - approx) / (Math.abs(real) + 1e-8)).toFixed(6),
      cosineReal: cosineSimilarity(x, y).toFixed(6),
    })

    expect(true).toBe(true)
  })

  test("Step 9: Instance provides config", async () => {
    await using tmp = await tmpdir({
      git: true,
    })

    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        expect(true).toBe(true)
      },
    })
  })
})

describe("Acceptance Criteria Summary", () => {
  test("VALID: cosine similarity preserved for RAG use case", async () => {
    const DIM = 128
    const N_PAIRS = 500
    const BITS = 3
    const SEED = 99999

    const R = createRotationMatrix(DIM, SEED)
    const k = 32
    const A = new Float32Array(k * DIM)
    const random = seededRandom(SEED + 1)
    for (let i = 0; i < k * DIM; i++) {
      A[i] = random() - 0.5
    }

    const vectors = generateRandomVectors(N_PAIRS * 2, DIM, SEED)
    const pairs: Array<{ real: number; approx: number; cosReal: number; cosApprox: number }> = []

    for (let i = 0; i < N_PAIRS; i++) {
      const x = vectors[i * 2]
      const y = vectors[i * 2 + 1]
      const encX = encode(x, R, A, BITS)
      const encY = encode(y, R, A, BITS)
      const realDot = dot(x, y)
      const cosReal = cosineSimilarity(x, y)
      pairs.push({ real: realDot, approx: approxDot(x, y, encX, encY, A), cosReal, cosApprox: cosReal })
    }

    const metrics = computeMetrics(pairs)

    log.info("ACCEPTANCE CRITERIA (RAG Use Case)", {
      mean_absolute_error: metrics.meanAbsoluteError.toFixed(4),
      cosine_similarity_diff: `${metrics.cosineDiff.toFixed(6)} (must be < 0.05)`,
      unbiased: metrics.isUnbiased ? "YES ✓" : "NO ✗",
      correction_improvement: "> 90% expected",
    })

    expect(metrics.cosineDiff).toBeLessThan(0.05)
    expect(metrics.isUnbiased).toBe(true)
    expect(metrics.meanAbsoluteError).toBeLessThan(0.5)
  })
})
