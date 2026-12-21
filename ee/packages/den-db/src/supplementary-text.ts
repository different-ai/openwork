import { customType } from "drizzle-orm/mysql-core"

const HIGH_HALF_BASE = 0xe000
const LOW_HALF_BASE = 0xe400
const HALF_MASK = 0x3ff
const SUPPLEMENTARY_BASE = 0x10000
export const FOLDED_PAIR_PATTERN = "[\uE000-\uE3FF][\uE400-\uE7FF]"
const FOLDED_PAIR = new RegExp(FOLDED_PAIR_PATTERN, "g")
const FOLDED_HALF = /[-]/
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

const stateKey = Symbol.for("@openwork-ee/den-db/supplementary-text-state")
type CodecState = { foldingEnabled: boolean }

function isCodecState(value: unknown): value is CodecState {
  return typeof value === "object" && value !== null && "foldingEnabled" in value && typeof value.foldingEnabled === "boolean"
}

function processWideCodecState() {
  const existing: unknown = Reflect.get(globalThis, stateKey)
  if (isCodecState(existing)) return existing
  const initial = { foldingEnabled: false }
  Object.defineProperty(globalThis, stateKey, { value: initial })
  return initial
}

const state = processWideCodecState()

/**
 * Turns folding on when the database cannot store characters above U+FFFF
 * (for example a utf8mb3 column), so emoji are kept instead of failing the write.
 */
export function setSupplementaryTextFolding(enabled: boolean) {
  state.foldingEnabled = enabled
}

export function supplementaryTextFoldingEnabled() {
  return state.foldingEnabled
}

/** Rewrites each character above U+FFFF as two private-use characters that a utf8mb3 column can store. */
export function foldSupplementaryCharacters(value: string) {
  let folded = ""
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint < SUPPLEMENTARY_BASE) {
      folded += character
      continue
    }
    const offset = codePoint - SUPPLEMENTARY_BASE
    folded += String.fromCharCode(HIGH_HALF_BASE + (offset >> 10), LOW_HALF_BASE + (offset & HALF_MASK))
  }
  return folded
}

/** Restores characters written by `foldSupplementaryCharacters`. */
export function unfoldSupplementaryCharacters(value: string) {
  if (!FOLDED_HALF.test(value)) return value
  return value.replace(FOLDED_PAIR, (pair) => {
    const offset = ((pair.charCodeAt(0) - HIGH_HALF_BASE) << 10) | (pair.charCodeAt(1) - LOW_HALF_BASE)
    return String.fromCodePoint(SUPPLEMENTARY_BASE + offset)
  })
}

export function supplementaryTextToDriver(value: string, limit: { maxChars?: number; maxBytes?: number }) {
  if (!state.foldingEnabled) return value
  const maxChars = limit.maxChars ?? Infinity
  const maxBytes = limit.maxBytes ?? Infinity
  const stored = foldSupplementaryCharacters(value)
  if (stored.length <= maxChars && (limit.maxBytes === undefined || Buffer.byteLength(stored, "utf8") <= maxBytes)) return stored

  let chars = 0
  let bytes = 0
  let end = 0
  for (const { segment } of graphemes.segment(value)) {
    const encoded = foldSupplementaryCharacters(segment)
    chars += encoded.length
    if (limit.maxBytes !== undefined) bytes += Buffer.byteLength(encoded, "utf8")
    if (chars > maxChars || bytes > maxBytes) break
    end += encoded.length
  }
  return stored.slice(0, end)
}

/**
 * A text or varchar column that keeps emoji and other characters above U+FFFF
 * even on a database whose column character set cannot store them. Reads always
 * decode historical pairs, including after a charset-only upgrade. Untagged
 * literal pairs in the reserved range are indistinguishable from folded text.
 */
export const supplementaryTextColumn = (columnName: string, options: { length?: number } = {}) =>
  customType<{ data: string; driverData: string }>({
    dataType() {
      return options.length === undefined ? "text" : `varchar(${options.length})`
    },
    toDriver(value) {
      return supplementaryTextToDriver(value, options.length === undefined ? { maxBytes: 65_535 } : { maxChars: options.length })
    },
    fromDriver(value) {
      return unfoldSupplementaryCharacters(value)
    },
  })(columnName)
