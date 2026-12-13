import { getToolName } from "ai"
import { getToolFamily, type AnyToolPart } from "@/lib/tool-aggregate"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { fileActivityLabel } from "./file-activity-label"
import { commandIntent } from "./command-intent"
import { browserActivityLabel } from "./browser-activity-label"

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

function together(labels: string[]) {
  const [first, second] = [...new Set(labels)].filter((label, index) => index === 0 || !/^(?:Ran|Running) (?:a command|\d+ commands)$|^Private value activity$/.test(label))
  if (!first || !second || first === second || first.length + second.length > 86) return first
  return `${first}, ${second.charAt(0).toLowerCase()}${second.slice(1)}`
}

export function foldedActivity(parts: readonly AnyToolPart[], describe: (part: AnyToolPart) => string) {
  const buckets = new Map<string, AnyToolPart[]>()
  for (const part of parts) {
    const name = getToolName(part)
    const kind = getToolFamily(part) ?? (name.startsWith("browser_") ? "browser" : name)
    const group = buckets.get(kind) ?? []
    group.push(part)
    buckets.set(kind, group)
  }
  const candidates: { label: string; priority: number }[] = []
  for (const [kind, group] of buckets) {
    const active = group.findLast(isToolPartInFlight)
    const last = active ?? group.at(-1)
    if (!last) continue
    const add = (label: string | null | undefined, priority: number, running = Boolean(active)) => {
      if (label) candidates.push({ label, priority: priority + (running ? 100 : 0) })
    }
    const n = group.length
    switch (kind) {
      case "edit": case "read": case "search":
        add(fileActivityLabel(group, Boolean(active)), kind === "edit" ? 90 : kind === "read" ? 35 : 30)
        break
      case "browser": add(browserActivityLabel(group, Boolean(active)), 75); break
      case "task": add(active ? "Working with agents" : n === 1 ? "Called an agent" : `Called agents ${n} times`, 70); break
      case "webfetch": add(`${active ? "Reading" : "Read"} ${n === 1 ? "a web page" : `${n} web pages`}`, 70); break
      case "websearch": add(`${active ? "Searching" : "Searched"} the web${n > 1 ? ` (${n} searches)` : ""}`, 72); break
      case "command": case "shell": {
        const targets = new Set<string>()
        const intents = new Map<string, AnyToolPart>()
        let searches = 0
        for (const part of group) {
          const intent = commandIntent(part.input, false)
          if (!intent) continue
          if (intent === "Searched code") searches++
          if (intent === "Read files") {
            const subject = inspectionSubject(part.input)
            if (subject) targets.add(subject)
          }
          if (!intents.has(intent) || isToolPartInFlight(part)) intents.set(intent, part)
        }
        if (targets.size) {
          const reading = active && commandIntent(active.input, false) === "Read files"
          add(`${reading ? "Reviewing" : "Reviewed"} ${[...targets].slice(0, 2).join(" and ")}`, 64, Boolean(reading))
          intents.delete("Read files")
        }
        for (const [intent, part] of intents) {
          const running = isToolPartInFlight(part)
          const label = commandIntent(part.input, running)
          const priority = /tests|checks|types|code style|a build/.test(intent) ? 80 : intent === "Searched code" ? 44 : 25
          add(searches > 1 && intent === "Searched code" ? `${running ? "Running" : "Ran"} ${searches} code searches` : label, priority, running)
        }
        if (!intents.size && !targets.size) add(`${active ? "Running" : "Ran"} ${n === 1 ? "a command" : `${n} commands`}`, 1, false)
        break
      }
      case "use_private_values": add("Private value activity", 3); break
      case "skill": add(n === 1 ? describe(last) : `Used ${n} skills`, 10); break
      default: add(describe(last), 68)
    }
  }
  return together(candidates.sort((a, b) => b.priority - a.priority).map(item => item.label))
}
