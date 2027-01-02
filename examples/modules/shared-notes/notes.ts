import type { Fields } from "openwork:workspace"

export type Note = { text: string }

export function isNote(value: Fields): value is Note {
  return typeof value.text === "string" && value.text.trim().length > 0
}

export function compatibility(count: number) {
  if (!count) return ""
  return count === 1
    ? "This version can’t display one saved note. Its data is unchanged."
    : "This version can’t display " + count + " saved notes. Their data is unchanged."
}
