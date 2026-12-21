const block = 512
const decoder = new TextDecoder()

function field(bytes: Uint8Array, start: number, length: number) {
  const slice = bytes.subarray(start, start + length)
  const end = slice.indexOf(0)
  return decoder.decode(end < 0 ? slice : slice.subarray(0, end))
}

function extendedPath(record: Uint8Array) {
  let offset = 0
  let path: string | null = null
  while (offset < record.length) {
    const space = record.indexOf(32, offset)
    const length = space < 0 ? 0 : Number(decoder.decode(record.subarray(offset, space)))
    if (!Number.isSafeInteger(length) || length <= 0) break
    const entry = decoder.decode(record.subarray(space + 1, offset + length - 1))
    if (entry.startsWith("path=")) path = entry.slice(5)
    offset += length
  }
  return path
}

export function readArchivedFile(tar: Uint8Array, wanted: string): Uint8Array<ArrayBuffer> | null {
  let offset = 0
  let named: string | null = null
  while (offset + block <= tar.length) {
    const header = tar.subarray(offset, offset + block)
    const type = String.fromCharCode(header[156] ?? 0)
    const short = field(header, 0, 100)
    if (!short && type === "\0") break
    const size = Number.parseInt(field(header, 124, 12).trim() || "0", 8)
    if (!Number.isSafeInteger(size) || size < 0) return null
    const body = tar.subarray(offset + block, offset + block + size)
    if (body.length !== size) return null
    offset += block + Math.ceil(size / block) * block
    if (type === "L") {
      named = field(body, 0, body.length)
      continue
    }
    if (type === "x") {
      named = extendedPath(body) ?? named
      continue
    }
    if (type === "g") continue
    const prefix = field(header, 257, 6) === "ustar" ? field(header, 345, 155) : ""
    const name = named ?? (prefix ? `${prefix}/${short}` : short)
    named = null
    if ((type === "0" || type === "\0") && name.replace(/^\.\//, "") === wanted) return new Uint8Array(body)
  }
  return null
}
