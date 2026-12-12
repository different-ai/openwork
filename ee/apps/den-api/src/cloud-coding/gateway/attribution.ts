import { normalizeCommitMessage } from "./git-objects.js"

const OPENWORK_TRAILER = "Co-authored-by: OpenWork Contributor <openwork-contributor@users.noreply.github.com>"
const OPENWORK_FOOTER = "Co-authored by OpenWork"
const OPENWORK_TRAILER_LINE = /^co-authored-by[ \t]*:[ \t]*openwork[ \t]+contributor[ \t]+<openwork-contributor@users\.noreply\.github\.com>[ \t]*$/i
const TRAILER_LINE = /^[\w-]+[ \t]*:/
const PARAGRAPH_BREAK = /\n(?:[ \t]*\n)+/

export function attributedCommitMessage(message: string): string {
  const text = normalizeCommitMessage(message).trimEnd()
  if (!text || OPENWORK_TRAILER_LINE.test(text)) return `${OPENWORK_TRAILER}\n`

  const paragraphs = text.split(PARAGRAPH_BREAK)
  const lines = (paragraphs.at(-1) ?? "").split("\n")
  const hasTrailerBlock = paragraphs.length > 1 && TRAILER_LINE.test(lines[0] ?? "") &&
    lines.every((line) => TRAILER_LINE.test(line) || /^[ \t]/.test(line))

  if (hasTrailerBlock && lines.some((line) => OPENWORK_TRAILER_LINE.test(line))) return `${text}\n`
  return `${text}${hasTrailerBlock ? "\n" : "\n\n"}${OPENWORK_TRAILER}\n`
}

export function attributedPullRequestBody(body: string | null | undefined): string {
  const text = (body ?? "").replace(/\r\n?/g, "\n").trimEnd()
  if (!text) return OPENWORK_FOOTER
  if (text.split(PARAGRAPH_BREAK).at(-1) === OPENWORK_FOOTER) return text
  return `${text}\n\n${OPENWORK_FOOTER}`
}
