import path from "path"

const MAX = 500

function count(text: string) {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length
}

function cut(text: string, max = MAX) {
  const out: string[] = []
  const parts = text
    .split(/\n{2,}/)
    .map((item) => item.trim())
    .filter(Boolean)

  let buf = ""
  let size = 0

  const push = (item: string) => {
    const next = item.trim()
    if (!next) return
    if (count(next) <= max) {
      out.push(next)
      return
    }

    const words = next.split(/\s+/).filter(Boolean)
    for (let i = 0; i < words.length; i += max) out.push(words.slice(i, i + max).join(" "))
  }

  for (const item of parts) {
    const next = count(item)
    if (!buf) {
      buf = item
      size = next
      continue
    }
    if (size + next <= max) {
      buf += "\n\n" + item
      size += next
      continue
    }
    push(buf)
    buf = item
    size = next
  }

  if (buf) push(buf)
  return out
}

function md(text: string) {
  const rows = text.split("\n")
  const out: string[] = []
  let head = ""
  let buf: string[] = []

  const push = () => {
    const body = buf.join("\n").trim()
    buf = []
    if (!body && !head) return
    out.push(...cut([head, body].filter(Boolean).join("\n\n")))
  }

  for (const row of rows) {
    if (/^#{1,6}\s+/.test(row)) {
      push()
      head = row.trim()
      continue
    }
    buf.push(row)
  }

  push()
  return out
}

function code(text: string) {
  const rows = text.split("\n")
  const out: string[] = []
  let buf: string[] = []

  const push = () => {
    const body = buf.join("\n").trim()
    buf = []
    if (!body) return
    out.push(...cut(body))
  }

  for (const row of rows) {
    if (
      /^(export\s+)?(async\s+)?function\s+\w+/.test(row) ||
      /^(export\s+)?class\s+\w+/.test(row) ||
      /^(export\s+)?(const|let|var)\s+\w+\s*=\s*(async\s*)?\(/.test(row) ||
      /^(export\s+)?(interface|type)\s+\w+/.test(row)
    ) {
      push()
    }
    buf.push(row)
  }

  push()
  return out
}

export function chunkContent(text: string, file?: string) {
  const ext = file ? path.extname(file).toLowerCase() : ""
  const out = (
    ext === ".md" || ext === ".mdx"
      ? md(text)
      : [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".rs", ".py", ".go"].includes(ext)
        ? code(text)
        : cut(text)
  )
    .map((item) => item.trim())
    .filter(Boolean)

  return out.length ? out : cut(text)
}
