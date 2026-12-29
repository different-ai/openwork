import { getToolName } from "ai"
import { getToolFamily, type AnyToolPart } from "@/lib/tool-aggregate"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { fileActivityLabel } from "./file-activity-label"
import { commandIntent, commandIntentKey } from "./command-intent"
import { browserActivityLabel, isBrowserStep } from "./browser-activity-label"
import { t } from "@/i18n"

const subjects = [
  [/\bproducts?\b/, "command_activity.subject_product_pages"], [/\b(nav|navigation|menu|navbar)\b/, "command_activity.subject_navigation"],
  [/\b(home|homepage)\b/, "command_activity.subject_the_homepage"], [/\b(settings|preferences)\b/, "command_activity.subject_settings"],
  [/\b(notify|notifications?)\b/, "command_activity.subject_notifications"], [/\b(pricing|billing)\b/, "command_activity.subject_billing"],
  [/\b(calendar|schedule)\b/, "command_activity.subject_the_calendar"], [/\b(readme|docs)\b/, "command_activity.subject_documentation"],
  [/\b(artifact|artifacts)\b/, "command_activity.subject_artifacts"], [/\b(chat|message-list)\b/, "command_activity.subject_chat"],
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

const READ_FILES = "command_activity.read_files"
const SEARCHED_CODE = "command_activity.searched_code"

export function commandGroup(input: unknown) {
  const intent = commandIntentKey(input, false)
  if (intent === READ_FILES) return "file inspections"
  if (intent === SEARCHED_CODE) return "code searches"
  return null
}

type Describe = (part: AnyToolPart) => string
type Clause = { label: string; priority: number; count: number; generic: boolean }

export function currentActionLabel(parts: readonly AnyToolPart[], describe: Describe): string | undefined {
  const part = parts.findLast(isToolPartInFlight)
  if (!part) return
  const label = rankedClauses([part], describe, "live")[0]?.label.trim().replace(/\.+$/, "")
  if (!label || label === getToolName(part) || label === part.toolCallId || /[{}]|^\[/.test(label)) return t("session.subagent_tracker_working_prefix")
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
  const next = clauses.find(({ label, generic }) => label !== first.label && !generic)
  const second = next && first.label.length + next.label.length <= 86 ? next : undefined
  const label = second ? `${first.label}, ${second.label.charAt(0).toLowerCase()}${second.label.slice(1)}` : first.label
  const more = total === undefined ? 0 : total - first.count - (second?.count ?? 0)
  const last = second && clauses.find(clause => clause.label !== first.label && clause.label !== second.label)
  if (last && last.count === more && label.length + last.label.length <= 86) return `${label}, ${last.label.charAt(0).toLowerCase()}${last.label.slice(1)}`
  return more ? (second ? t("session.and_more_steps", { count: more, label }) : t("session.and_more_steps_2", { count: more, label })) : label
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
    const add = (label: string | null | undefined, priority: number, running = Boolean(active), count = n, generic = false) => {
      if (label) candidates.push({ label, priority: priority + (running ? 100 : 0), count, generic })
    }
    switch (kind) {
      case "edit": case "read": case "search":
        add(fileActivityLabel(group, Boolean(active)), kind === "edit" ? 90 : kind === "read" ? 35 : 30)
        break
      case "browser": add(browserActivityLabel(group, Boolean(active)), 75); break
      case "task": add(active ? t("session.working_with_agents") : n === 1 ? t("session.called_an_agent") : t("session.called_agents_times", { n }), 70); break
      case "webfetch": add((active ? t("session.reading_web_pages", { count: n }) : t("session.read_web_pages", { count: n })), 70); break
      case "websearch": add((active ? t("session.searching_the_web_searches", { count: n }) : t("session.searched_the_web_searches", { count: n })), 72); break
      case "command": case "shell": {
        if (mode === "live") {
          add(commandIntent(last.input, true) ?? t("common.running_a_command"), 1)
          break
        }
        const targets = new Set<string>()
        const intents = new Map<string, { part: AnyToolPart; count: number }>()
        for (const part of group) {
          const intent = commandIntentKey(part.input, false)
          if (!intent) continue
          if (intent === READ_FILES) {
            const subject = inspectionSubject(part.input)
            if (subject) targets.add(subject)
          }
          const entry = intents.get(intent) ?? { part, count: 0 }
          entry.count++
          if (isToolPartInFlight(part)) entry.part = part
          intents.set(intent, entry)
        }
        for (const [intent, { part, count }] of intents) {
          if (intent === READ_FILES && targets.size) {
            const reading = active && commandIntentKey(active.input, false) === intent
            const [first = "", second] = [...targets].map(key => t(key))
            const value = second ? t("command_activity.subject_pair", { first, second }) : first
            add((reading ? t("session.reviewing", { value }) : t("session.reviewed", { value })), 64, Boolean(reading), count)
            continue
          }
          const running = isToolPartInFlight(part)
          const label = commandIntent(part.input, running)
          const priority = /tests|checks|types|code_style|a_build/.test(intent) ? 80 : intent === SEARCHED_CODE ? 44 : 25
          add(count > 1 && intent === SEARCHED_CODE ? (running ? t("session.running_code_searches", { total: count }) : t("session.ran_code_searches", { total: count })) : label, priority, running, count)
        }
        if (!intents.size) add((active ? t("session.running_commands", { count: n }) : t("session.ran_commands", { count: n })), 1, false, n, true)
        break
      }
      case "use_private_values": add(mode === "live" ? t("common.using_private_values") : mode === "recap" ? t("common.used_private_values") : t("session.private_value_activity"), 3, Boolean(active), n, true); break
      case "skill": add(n === 1 ? describe(last) : t("session.used_skills", { n }), 10); break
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
