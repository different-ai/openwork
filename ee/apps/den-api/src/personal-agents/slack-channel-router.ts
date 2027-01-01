export const SLACK_AGENT_SILENT_TOKEN = "[NO_REPLY]"
export const MAX_AGENTS_PER_SLACK_CHANNEL = 10

export type SlackChannelAgentCandidate = {
  agentId: string
  agentName: string
  displayName: string
  summary: string
}

export type SlackChannelRoute = {
  mode: "single" | "explicit" | "everyone" | "thread" | "relevant" | "fallback"
  primary: SlackChannelAgentCandidate
  selected: SlackChannelAgentCandidate[]
  teammates: SlackChannelAgentCandidate[]
}

const stopwords = new Set([
  "about", "after", "again", "all", "also", "and", "are", "been", "before", "being", "but", "can", "could",
  "did", "does", "doing", "everyone", "for", "from", "had", "has", "have", "here", "how", "into", "its",
  "just", "like", "may", "more", "most", "not", "now", "only", "other", "our", "out", "over", "please",
  "should", "some", "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "those",
  "through", "too", "under", "very", "was", "were", "what", "when", "where", "which", "while", "who", "why",
  "will", "with", "would", "you", "your",
])

export function isSilentAgentReply(text: string | null | undefined): boolean {
  let value = text?.trim().toUpperCase() ?? ""
  while (value.length >= 2) {
    const wrapper = value[0]
    if ((wrapper !== "`" && wrapper !== "\"" && wrapper !== "'") || !value.endsWith(wrapper)) break
    value = value.slice(1, -1).trim()
  }
  return value === SLACK_AGENT_SILENT_TOKEN || value === "NO_REPLY"
}

export function extractAgentSummary(brief: string): string {
  const lines = brief.split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (!trimmed || /^(?:#|=+$|-+$)/.test(trimmed)) continue
    if (/^\s*(?:=+|-+)\s*$/.test(lines[index + 1] ?? "")) continue
    const summary = trimmed.replace(/^[#*\-\s]+/, "").replace(/[#*]/g, "").replace(/\s+/g, " ").trim()
    if (summary) return summary.slice(0, 160).trimEnd()
  }
  return ""
}

function tokens(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []
  return new Set(words.filter((word) => !stopwords.has(word)))
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function explicitAgents(candidates: readonly SlackChannelAgentCandidate[], text: string): SlackChannelAgentCandidate[] {
  const names = new Map<string, SlackChannelAgentCandidate[]>()
  for (const candidate of candidates) {
    const aliases = new Set([candidate.displayName.trim().toLowerCase(), candidate.agentName.trim().toLowerCase()])
    for (const name of aliases) {
      if (name.length < 2) continue
      const agents = names.get(name)
      if (agents) agents.push(candidate)
      else names.set(name, [candidate])
    }
  }
  if (names.size === 0) return []

  const alternatives = [...names.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp).join("|")
  const mentions = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_])(?:${alternatives})(?![\\p{L}\\p{N}\\p{M}_])`, "gu")
  const matched = new Map<string, SlackChannelAgentCandidate>()
  for (const [name] of text.toLowerCase().matchAll(mentions)) {
    for (const candidate of names.get(name) ?? []) {
      if (!matched.has(candidate.agentId)) matched.set(candidate.agentId, candidate)
    }
  }
  return [...matched.values()]
}

export function routeSlackChannelAgents(
  candidates: readonly SlackChannelAgentCandidate[],
  messageText: string,
  options?: { lastAgentId?: string | null },
): SlackChannelRoute | null {
  if (candidates.length === 0) return null
  const first = candidates[0]
  if (candidates.length === 1) return { mode: "single", primary: first, selected: [first], teammates: [] }

  const text = messageText.replace(/<@[a-z0-9]+(?:\|[^>]+)?>/gi, " ")
  const explicit = explicitAgents(candidates, text)
  if (explicit.length > 0) {
    const selectedIds = new Set(explicit.map((candidate) => candidate.agentId))
    return {
      mode: "explicit",
      primary: explicit[0],
      selected: explicit,
      teammates: candidates.filter((candidate) => !selectedIds.has(candidate.agentId)),
    }
  }
  if (/@(?:everyone|all)\b/i.test(text)) {
    return { mode: "everyone", primary: first, selected: [...candidates], teammates: candidates.slice(1) }
  }

  const messageWords = tokens(text)
  let top = first
  let topScore = -1
  let threadAgent: SlackChannelAgentCandidate | undefined
  let threadScore = 0
  for (const candidate of candidates) {
    let score = 0
    for (const word of tokens(`${candidate.displayName} ${candidate.agentName} ${candidate.summary}`)) {
      if (messageWords.has(word)) score++
    }
    if (score > topScore) {
      top = candidate
      topScore = score
    }
    if (candidate.agentId === options?.lastAgentId) {
      threadAgent = candidate
      threadScore = score
    }
  }

  const preferredThreadAgent = topScore < 2 || topScore <= threadScore ? threadAgent : undefined
  const primary = preferredThreadAgent ?? top
  return {
    mode: preferredThreadAgent ? "thread" : topScore >= 1 ? "relevant" : "fallback",
    primary,
    selected: [primary],
    teammates: candidates.filter((candidate) => candidate.agentId !== primary.agentId),
  }
}
