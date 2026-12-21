import type { OutputFilter } from "./io.ts"

const REPLACEMENT = "[secret]"

/** The spellings a program is likely to print a value in: as it is, URL-encoded, JSON-escaped, base64 and hex. */
export function valueForms(value: string): string[] {
  const bytes = Buffer.from(value, "utf8")
  const forms = [
    value,
    encodeURIComponent(value),
    JSON.stringify(value).slice(1, -1),
    bytes.toString("base64"),
    bytes.toString("base64").replace(/=+$/, ""),
    bytes.toString("base64url"),
    bytes.toString("hex"),
  ]
  return [...new Set(forms.filter((form) => form.length >= 4))].sort((a, b) => b.length - a.length)
}

function replaceAll(text: string, forms: string[]): string {
  let cleaned = text
  for (const form of forms) cleaned = cleaned.split(form).join(REPLACEMENT)
  return cleaned
}

/**
 * Replace a value in text that arrives in pieces. The end of each piece is held
 * back until the next one, so a value split across two pieces is still found.
 */
export function outputScrubber(values: string[]): OutputFilter {
  const forms = [...new Set(values.flatMap(valueForms))].sort((a, b) => b.length - a.length)
  const keep = Math.max(0, ...forms.map((form) => form.length - 1))
  let held = ""
  return {
    push(text) {
      const cleaned = replaceAll(held + text, forms)
      const ready = cleaned.length > keep ? cleaned.slice(0, cleaned.length - keep) : ""
      held = cleaned.slice(ready.length)
      return ready
    },
    end() {
      const rest = replaceAll(held, forms)
      held = ""
      return rest
    },
  }
}
