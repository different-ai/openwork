import { getToolName } from "ai"
import { getToolFamily, type AnyToolPart } from "@/lib/tool-aggregate"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { fileActivityLabel } from "./file-activity-label"
import { commandIntent } from "./command-intent"
import { browserActivityLabel, isBrowserStep } from "./browser-activity-label"

const subjects = [
  [/\bproducts?\b/, "product pages"], [/\b(nav|navigation|menu|navbar)\b/, "navigation"],
  [/\b(home|homepage)\b/, "the homepage"], [/\b(settings|preferences)\b/, "settings"],
  [/\b(notify|notifications?)\b/, "notifications"], [/\b(pricing|billing)\b/, "billing"],
  [/\b(calendar|schedule)\b/, "the calendar"], [/\b(readme|docs)\b/, "documentation"],
  [/\b(artifact|artifacts)\b/, "artifacts"], [/\b(chat|message-list)\b/, "chat"],
] as const

function inspectionSubject(input: unknown) {
  if (!input || typeof input !== "object" || !("command" in input) || typeof input.command !== "string") return
  const command = input.command.trim()
  if (!/^(?:cat|head|tail|less|sed\s+-n)\s/.test(command)) return
  const path = command.replace(/^sed\s+-n\s+(?:'[^']*'|"[^"]*"|\S+)\s+/, "").split(/[|;&\n]/, 1)[0]?.trim().split(/\s+/).at(-1)?.replace(/^['"]|['"]$/g, "")
  if (!path || !/^[\w./-]+$/.test(path)) return
  const target = path.split("/").at(-1)?.toLowerCase().replaceAll("_", "-") ?? ""
  return subjects.find(([pattern]) => pattern.test(target))?.[1]
}

export function commandGroup(input: unknown) {
  const intent = commandIntent(input, false)
  if (intent === "Read files") return "file inspections"
  if (intent === "Searched code") return "code searches"
  return null
}

type Describe = (part: AnyToolPart) => string
type Clause = { label: string; priority: number; count: number }

export function currentActionLabel(parts: readonly AnyToolPart[], describe: Describe): string | undefined {
  const part = parts.findLast(isToolPartInFlight)
  if (!part) return
  const label = rankedClauses([part], describe, "live")[0]?.label.trim().replace(/\.+$/, "")
  if (!label || label === getToolName(part) || label === part.toolCallId || /[{}]|^\[/.test(label)) return "Working"
  return label.charAt(0).toUpperCase() + label.slice(1)
}

export function turnRecap(parts: readonly AnyToolPart[], describe: Describe): string | undefined {
  const calls = new Map<string, AnyToolPart>()
  for (const part of parts) {
    calls.set(part.toolCallId, part.state === "input-streaming" || part.state === "input-available"
      ? { ...part, state: "output-available", output: undefined } : part)
  }
  return together(rankedClauses([...calls.values()], describe, "recap"), calls.size)
}

export function foldedActivity(parts: readonly AnyToolPart[], describe: Describe) {
  return together(rankedClauses(parts, describe, "folded"))
}

function together(clauses: Clause[], total?: number) {
  const first = clauses[0]
  if (!first) return
  const next = clauses.find(({ label }) => label !== first.label && !/^(?:Ran|Running) (?:a command|\d+ commands)$|^Private value activity$|^Used private values$/.test(label))
  const second = next && first.label.length + next.label.length <= 86 ? next : undefined
  const label = second ? `${first.label}, ${second.label.charAt(0).toLowerCase()}${second.label.slice(1)}` : first.label
  const more = total === undefined ? 0 : total - first.count - (second?.count ?? 0)
  const last = second && clauses.find(clause => clause.label !== first.label && clause.label !== second.label)
  if (last && last.count === more && label.length + last.label.length <= 86) return `${label}, ${last.label.charAt(0).toLowerCase()}${last.label.slice(1)}`
  return more ? `${label}${second ? "," : ""} and ${more} more ${more === 1 ? "step" : "steps"}` : label
}

function rankedClauses(parts: readonly AnyToolPart[], describe: Describe, mode: "live" | "recap" | "folded") {
  const buckets = new Map<string, AnyToolPart[]>()
  for (const part of parts) {
    const name = getToolName(part)
    const tool = name === "search" && mode !== "folded" ? "capability-search" : name
    const kind = getToolFamily(part) ?? (isBrowserStep(part) ? "browser" : tool)
    const group = buckets.get(kind) ?? []
    group.push(part)
    buckets.set(kind, group)
  }
  const candidates: Clause[] = []
  for (const [kind, group] of buckets) {
    const active = group.findLast(isToolPartInFlight)
    const last = active ?? group.at(-1)
    if (!last) continue
    const n = group.length
    const add = (label: string | null | undefined, priority: number, running = Boolean(active), count = n) => {
      if (label) candidates.push({ label, priority: priority + (running ? 100 : 0), count })
    }
    switch (kind) {
      case "edit": case "read": case "search":
        add(fileActivityLabel(group, Boolean(active)), kind === "edit" ? 90 : kind === "read" ? 35 : 30)
        break
      case "browser": add(browserActivityLabel(group, Boolean(active)), 75); break
      case "task": add(active ? "Working with agents" : n === 1 ? "Called an agent" : `Called agents ${n} times`, 70); break
      case "webfetch": add(`${active ? "Reading" : "Read"} ${n === 1 ? "a web page" : `${n} web pages`}`, 70); break
      case "websearch": add(`${active ? "Searching" : "Searched"} the web${n > 1 ? ` (${n} searches)` : ""}`, 72); break
      case "command": case "shell": {
        if (mode === "live") {
          add(commandIntent(last.input, true) ?? "Running a command", 1)
          break
        }
        const targets = new Set<string>()
        const intents = new Map<string, { part: AnyToolPart; count: number }>()
        for (const part of group) {
          const intent = commandIntent(part.input, false)
          if (!intent) continue
          if (intent === "Read files") {
            const subject = inspectionSubject(part.input)
            if (subject) targets.add(subject)
          }
          const entry = intents.get(intent) ?? { part, count: 0 }
          entry.count++
          if (isToolPartInFlight(part)) entry.part = part
          intents.set(intent, entry)
        }
        for (const [intent, { part, count }] of intents) {
          if (intent === "Read files" && targets.size) {
            const reading = active && commandIntent(active.input, false) === intent
            add(`${reading ? "Reviewing" : "Reviewed"} ${[...targets].slice(0, 2).join(" and ")}`, 64, Boolean(reading), count)
            continue
          }
          const running = isToolPartInFlight(part)
          const label = commandIntent(part.input, running)
          const priority = /tests|checks|types|code style|a build/.test(intent) ? 80 : intent === "Searched code" ? 44 : 25
          add(count > 1 && intent === "Searched code" ? `${running ? "Running" : "Ran"} ${count} code searches` : label, priority, running, count)
        }
        if (!intents.size) add(`${active ? "Running" : "Ran"} ${n === 1 ? "a command" : `${n} commands`}`, 1, false)
        break
      }
      case "use_private_values": add(mode === "live" ? "Using private values" : mode === "recap" ? "Used private values" : "Private value activity", 3); break
      case "skill": add(n === 1 ? describe(last) : `Used ${n} skills`, 10); break
      default: add(describe(last), 68, Boolean(active), 1)
    }
  }
  return candidates.sort((a, b) => b.priority - a.priority)
}

export function thoughtHeading(text: string): string | undefined {
  const heading = [...text.matchAll(/^\s*\*\*(.+?)\*\*\s*$/gm)].at(-1)?.[1]
  const sentence = text.split(/\n\s*\n/).findLast(paragraph => paragraph.trim())?.trim().split(/(?<=[.!?])\s/, 1)[0]
  const label = (heading ?? sentence)?.replace(/[*_#>]/g, "").replace(/\s+/g, " ").trim().replace(/[.:]$/, "")
  if (!label || label.length < 8 || label.length > 90 || /[`{}<>\\]|https?:|\/[\w.-]+\//.test(label)) return
  return label.charAt(0).toUpperCase() + label.slice(1)
}
