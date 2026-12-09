import { customType } from "drizzle-orm/mysql-core"

const HIGH_HALF_BASE = 0xe000
const LOW_HALF_BASE = 0xe400
const HALF_MASK = 0x3ff
const SUPPLEMENTARY_BASE = 0x10000
const FOLDED_PAIR = /[-][-]/g
const FOLDED_HALF = /[-]/

let foldingEnabled = false

/**
 * Turns folding on when the database cannot store characters above U+FFFF
 * (for example a utf8mb3 column), so emoji are kept instead of failing the write.
 */
export function setSupplementaryTextFolding(enabled: boolean) {
  foldingEnabled = enabled
}

export function supplementaryTextFoldingEnabled() {
  return foldingEnabled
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

function endsWithHighHalf(value: string) {
  const last = value.charCodeAt(value.length - 1)
  return last >= HIGH_HALF_BASE && last < LOW_HALF_BASE
}

function trimToLimit(value: string, limit: { maxChars?: number; maxBytes?: number }) {
  let trimmed = limit.maxChars !== undefined && value.length > limit.maxChars ? value.slice(0, limit.maxChars) : value
  if (limit.maxBytes !== undefined && Buffer.byteLength(trimmed, "utf8") > limit.maxBytes) {
    let bytes = 0
    let end = 0
    for (const character of trimmed) {
      const characterBytes = Buffer.byteLength(character, "utf8")
      if (bytes + characterBytes > limit.maxBytes) break
      bytes += characterBytes
      end += character.length
    }
    trimmed = trimmed.slice(0, end)
  }
  return trimmed !== value && endsWithHighHalf(trimmed) ? trimmed.slice(0, -1) : trimmed
}

/** Prepares a value for a column that may not store characters above U+FFFF, staying within the column's size. */
export function supplementaryTextToDriver(value: string, limit: { maxChars?: number; maxBytes?: number }) {
  if (!foldingEnabled) return value
  return trimToLimit(foldSupplementaryCharacters(value), limit)
}

/**
 * A text or varchar column that keeps emoji and other characters above U+FFFF
 * even on a database whose column character set cannot store them.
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
