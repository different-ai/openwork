import { normalizeCommitMessage } from "./git-objects.js"

const OPENWORK_EMAIL = "278543003+openwork-cloud[bot]@users.noreply.github.com"
const OPENWORK_TRAILER = `Co-authored-by: OpenWork <${OPENWORK_EMAIL}>`
const OPENWORK_FOOTER = "Co-authored by OpenWork"
function isOpenWorkTrailer(line: string) {
  const email = /^co-authored-by[ \t]*:[^<>]*<([^<>]+)>[ \t]*$/i.exec(line)?.[1]?.toLowerCase()
  return email === OPENWORK_EMAIL || email === "openwork-contributor@users.noreply.github.com"
}
const TRAILER_LINE = /^[\w-]+[ \t]*:/
const PARAGRAPH_BREAK = /\n(?:[ \t]*\n)+/

export function attributedCommitMessage(message: string): string {
  const text = normalizeCommitMessage(message).trimEnd()
  if (!text || isOpenWorkTrailer(text)) return `${OPENWORK_TRAILER}\n`

  const paragraphs = text.split(PARAGRAPH_BREAK)
  const lines = (paragraphs.at(-1) ?? "").split("\n")
  const hasTrailerBlock = paragraphs.length > 1 && TRAILER_LINE.test(lines[0] ?? "") &&
    lines.every((line) => TRAILER_LINE.test(line) || /^[ \t]/.test(line))

  if (!hasTrailerBlock) return `${text}\n\n${OPENWORK_TRAILER}\n`
  const prefix = text.slice(0, text.length - lines.join("\n").length)
  const trailers = lines.filter(line => !isOpenWorkTrailer(line))
  return `${prefix}${[...trailers, OPENWORK_TRAILER].join("\n")}\n`
}

export function attributedPullRequestBody(body: string | null | undefined): string {
  const text = (body ?? "").replace(/\r\n?/g, "\n").trimEnd()
  if (!text) return OPENWORK_FOOTER
  if (text.split(PARAGRAPH_BREAK).at(-1) === OPENWORK_FOOTER) return text
  return `${text}\n\n${OPENWORK_FOOTER}`
}
