const textToken = /(?:\bid[ \t]*[:=][ \t]*)?((?:https?|ftps?|file):\/\/[^\s<>"'`]+|[a-z][a-z\d+.-]{0,31}:\/\/[^\s<>"'`\[\]()]+|[\p{L}\p{N}_@+-]+(?:\.[\p{L}\p{N}_@+-]+)*)/giu
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const hexId = /^(?:[a-f\d]{16}|[a-f\d]{32})$/i
const prefixedId = /^(?:(?:emc|atr|ipr|ipm)_|(?:ses|org|msg|prt|usr|mem|agt|aut|wf|con|mcp|team|run)_(?=[a-z_-]*\d))[a-z\d][a-z\d_-]*$/i
const connectorNames = new Map([
  ["notion", "Notion"], ["slack", "Slack"], ["linear", "Linear"], ["github", "GitHub"],
  ["gmail", "Gmail"], ["drive", "Drive"], ["google-drive", "Google Drive"],
  ["calendar", "Calendar"], ["google-calendar", "Google Calendar"], ["outlook", "Outlook"],
  ["teams", "Teams"], ["sharepoint", "SharePoint"], ["hubspot", "HubSpot"],
])
const connectorTool = /^(google[-_](?:drive|calendar)|[a-z]+)[-_]((?:add|append|archive|batch|create|delete|download|execute|fetch|find|get|insert|list|move|post|publish|query|read|remove|replace|reply|retrieve|schedule|search|send|set|trigger|update|upload|write)(?:[-_][a-z\d]+)+)$/i
const visibleUri = /^(?:https?|ftps?|file):\/\//i
const uri = /^[a-z][a-z\d+.-]*:\/\//i

function isDriveId(word: string): boolean {
  return /^[a-z\d_-]{25,}$/i.test(word) && /[a-z]/.test(word) && /[A-Z]/.test(word)
    && /\d/.test(word)
}

function cleanRedactedLine(line: string): string {
  return line.replace(/(?:https?|ftps?|file):\/\/[^\s<>"'`]+|(?<!`)`[ \t]*`(?!`)|"[ \t]*"|'[ \t]*'|\([ \t]*(?:id[ \t]*[:=][ \t]*)?\)|\[[ \t]*(?:id[ \t]*[:=][ \t]*)?\]|\{[ \t]*(?:id[ \t]*[:=][ \t]*)?\}|<[ \t]*(?:id[ \t]*[:=][ \t]*)?>|\bid[ \t]*[:=][ \t]*(?=$|[.,;!?)\]}])/gi,
    (part) => visibleUri.test(part) ? part : "")
    .replace(/[ \t]+/g, (space: string, offset: number, source: string) => {
      if (/[.,;!?]/.test(source.charAt(offset + space.length))) return ""
      return offset === 0 ? space : " "
    })
    .trimEnd()
}

export function hideRawIds(text: string): string {
  return text.split(/(\r\n|[\r\n\u2028\u2029])/u).map((line) => {
    let removed = false
    const scrubbed = line.replace(textToken, (match: string, token: string) => {
      if (visibleUri.test(token)) return match
      if (uri.test(token)) {
        removed = true
        return token.match(/[^.,;!?]([.,;!?]+)$/)?.[1] ?? ""
      }
      if (token.includes("@")) return match
      const [, opening = "", word = "", closing = ""] = token.match(/^(_*)([^_](?:.*[^_])?)(_*)$/u) ?? []
      if (uuid.test(word) || (hexId.test(word) && /[a-f]/i.test(word)) || prefixedId.test(word) || isDriveId(word)) {
        removed = true
        return ""
      }
      const tool = connectorTool.exec(word)
      const connector = tool && connectorNames.get(tool[1]?.toLowerCase().replaceAll("_", "-") ?? "")
      return connector && tool?.[2] ? match.slice(0, match.length - token.length) + opening + connector + " " + tool[2].replace(/[-_]/g, " ").toLowerCase() + closing : match
    })
    if (!removed) return scrubbed
    const cleaned = cleanRedactedLine(scrubbed)
    return line.startsWith(" ") || line.startsWith("\t") ? cleaned : cleaned.trimStart()
  }).join("")
}

const inlineLink = /!?\[([^\[\]]*)\]\((?:[^\s()[\]]|\([^\s()[\]]*\))*(?:[ \t]+"[^"\[\]]*")?\)/g
const tableSeparator = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?$/
const sentenceEnd = /[.!?。！？]+[”’"')\]]*/gu
const abbreviation = /\b(?:e\.g|i\.e|etc|vs|cf|approx|mr|mrs|ms|dr|prof|st|no|fig|(?:[a-z]\.)+[a-z])\.$/i
const outcomeLimit = 220

function plainInline(line: string): string {
  return line.replace(inlineLink, "$1")
    .replace(/<((?:https?:\/\/|[^<>\s@]+@)[^<>\s]+)>/gi, "$1")
    .replace(/https?:\/\/[^\s<>"'`]+|`+|\*+|_+|~~+/gi, (marker: string, offset: number, source: string) => {
      if (visibleUri.test(marker)) return marker
      if (marker.startsWith("_") && /[\p{L}\p{N}]/u.test(source.charAt(offset - 1))
        && /[\p{L}\p{N}]/u.test(source.charAt(offset + marker.length))) return marker
      return ""
    })
}

function plainMarkdown(text: string): string {
  const lines = text.split(/\r\n|[\n\r\u2028\u2029]/u)
  const body: string[] = []
  const titles: string[] = []
  let fence: string | undefined
  let inTable = false
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim().replace(/^(?:>[ \t]*)+/, "")
    const fenceMarker = /^(?:`{3,}|~{3,})/.exec(line)?.[0]
    if (fence) {
      if (fenceMarker?.startsWith(fence) && line === fenceMarker) fence = undefined
      continue
    }
    if (fenceMarker) {
      fence = fenceMarker
      continue
    }
    if (line.includes("|") && (inTable || tableSeparator.test(lines[index + 1]?.trim() ?? "") || line.startsWith("|"))) {
      inTable = true
      continue
    }
    inTable = false
    if (!line || tableSeparator.test(line) || /^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) continue
    const heading = /^#{1,6}[ \t]+/.test(line) || /^[-=]{2,}$/.test(lines[index + 1]?.trim() ?? "")
      || /^(?:\*\*[^*]+\*\*|__[^_]+__):?$/.test(line)
    if (/^={2,}$/.test(line)) continue
    const plain = plainInline(line.replace(/^#{1,6}[ \t]+|[ \t]+#+$/g, "")
      .replace(/^(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, ""))
    if (heading && !/[.!?。！？]$/u.test(plain)) titles.push(plain)
    else body.push(plain)
  }
  const scrubbed = hideRawIds(body.join("\n")).replace(/\s+/gu, " ").trim()
  return /[\p{L}\p{N}\p{S}]/u.test(scrubbed) ? scrubbed : hideRawIds(titles.join(" ")).replace(/\s+/gu, " ").trim()
}

function firstTwoSentences(text: string): string {
  let sentences = 0
  for (const end of text.matchAll(sentenceEnd)) {
    const next = end.index + end[0].length
    if (next < text.length && text[next] !== " " && !/[。！？]/u.test(end[0])) continue
    if (end[0].startsWith(".") && abbreviation.test(text.slice(Math.max(0, end.index - 16), end.index + 1))) continue
    if (++sentences === 2) return text.slice(0, next)
  }
  return text
}

export function automationOutcomeLine(text: string | null | undefined): string | null {
  const trimmed = text?.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed)
      return null
    } catch {}
  }
  const outcome = firstTwoSentences(plainMarkdown(trimmed))
  if (!/[\p{L}\p{N}\p{S}]/u.test(outcome)) return null
  if (outcome.length <= outcomeLimit) return outcome
  const words = outcome.slice(0, outcomeLimit).lastIndexOf(" ")
  if (words > 0) return outcome.slice(0, words) + "…"
  return outcome.slice(0, outcomeLimit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…"
}
