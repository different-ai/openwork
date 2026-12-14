import type { RunnerMessage } from "@openwork-ee/headless-protocol"
import type { PersonalAgentDesktopActivity, PersonalAgentDesktopPage, PersonalAgentDesktopView } from "@openwork/types/den/personal-agents"

type TurnWindow = {
  id: string
  status: "running" | "succeeded" | "failed"
}

function webAddress(value: unknown): URL | null {
  if (typeof value !== "string") return null
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url : null
  } catch {
    return null
  }
}

function pageId(url: string) {
  let hash = 0x811c9dc5
  for (let index = 0; index < url.length; index += 1) hash = Math.imul(hash ^ url.charCodeAt(index), 0x01000193)
  return (hash >>> 0).toString(36)
}

function pageOf(url: URL): PersonalAgentDesktopPage {
  const host = url.hostname.replace(/^www\./, "")
  const pathname = url.pathname.replace(/\/+$/, "")
  const title = pathname ? `${host}${pathname.length > 40 ? `${pathname.slice(0, 39)}…` : pathname}` : host
  return { id: pageId(url.href), url: url.href, title }
}

const BROWSER_ACTIONS: Array<[RegExp, string]> = [
  [/^(fill|select|set_checked)$/, "Filling in the form"],
  [/^click$/, "Clicking through the page"],
  [/^scroll$/, "Scrolling the page"],
  [/^key$/, "Typing on the page"],
]

function desktopUpdate(input: Record<string, unknown>): string | null {
  const described = typeof input.description === "string" && input.description.trim() ? input.description.trim() : null
  if (described) return described.slice(0, 120)
  const args = typeof input.args === "object" && input.args !== null ? Object.fromEntries(Object.entries(input.args)) : {}
  const operation = typeof input.operation === "string" ? input.operation : ""
  if (input.view === "browser") {
    const url = webAddress(args.url)
    if ((operation === "open" || operation === "navigate") && url) return `Opening ${pageOf(url).title}`
    if (operation === "observe") return "Looking at the page"
    if (operation === "extract") return "Reading the page"
    if (operation === "tabs") return "Checking open tabs"
    if (operation === "act" && Array.isArray(args.actions)) {
      const types = args.actions.map((action) => (typeof action === "object" && action !== null && "type" in action ? String(action.type ?? "") : ""))
      for (const [pattern, label] of BROWSER_ACTIONS) if (types.some((type) => pattern.test(type))) return label
    }
    return "Working in the browser"
  }
  const app = typeof args.app === "string" && /^[a-z][a-z0-9-]{0,30}$/i.test(args.app) ? args.app : null
  if (operation === "computer_launch") return app ? `Opening ${app[0]?.toUpperCase() ?? ""}${app.slice(1)}` : "Opening an app"
  if (operation === "computer_app_script") return app ? `Working in ${app[0]?.toUpperCase() ?? ""}${app.slice(1)}` : "Working in an app"
  if (operation === "computer_observe" || operation === "computer_zoom") return "Looking at the screen"
  if (operation === "computer_apps" || operation === "computer_discover") return "Checking what's installed"
  if (operation === "computer_act") return "Working in the app"
  return "Using its computer"
}

export function standingChatDesktopActivity(
  turns: readonly TurnWindow[],
  messages: readonly RunnerMessage[],
): Map<string, PersonalAgentDesktopActivity> {
  const byTurn = new Map<string, RunnerMessage[]>()
  for (const message of messages) {
    if (!message.messageId) continue
    const list = byTurn.get(message.messageId) ?? []
    list.push(message)
    byTurn.set(message.messageId, list)
  }

  const activities = new Map<string, PersonalAgentDesktopActivity>()
  for (const turn of turns) {
    const turnMessages = byTurn.get(turn.id) ?? []
    const results = new Map(turnMessages.flatMap((message) => (message.role === "tool" ? [[message.callId, message] as const] : [])))
    const views: PersonalAgentDesktopView[] = []
    const pages: PersonalAgentDesktopPage[] = []
    let lastUpdate: string | undefined
    let lastError: string | undefined
    let hasUnfinished = false

    for (const message of turnMessages) {
      if (message.role !== "assistant") continue
      for (const call of message.toolCalls) {
        if (call.name !== "desktop") continue
        const view: PersonalAgentDesktopView = call.input.view === "browser" ? "browser" : "computer"
        if (!views.includes(view)) views.push(view)
        const update = desktopUpdate(call.input)
        if (update) lastUpdate = update
        const args = typeof call.input.args === "object" && call.input.args !== null ? Object.fromEntries(Object.entries(call.input.args)) : {}
        const url = view === "browser" && (call.input.operation === "open" || call.input.operation === "navigate") ? webAddress(args.url) : null
        if (url) {
          const page = pageOf(url)
          if (!pages.some((entry) => entry.id === page.id) && pages.length < 12) pages.push(page)
        }
        const result = results.get(call.id)
        if (!result) hasUnfinished = true
        else if (result.isError) lastError = view === "browser" ? "The browser action couldn't finish." : "The computer action couldn't finish."
        else lastError = undefined
      }
    }

    if (views.length === 0) continue
    const working = turn.status === "running"
    const failed = !working && (turn.status === "failed" || Boolean(lastError) || hasUnfinished)
    const status = working ? "working" : failed ? "failed" : "completed"
    const lastPage = pages.at(-1)
    const summary = !working && lastPage
      ? pages.length > 1 ? `Opened ${lastPage.title} and ${pages.length - 1} more` : `Opened ${lastPage.title}`
      : lastUpdate ?? (views[0] === "browser" ? "Used the browser" : "Used its computer")

    activities.set(turn.id, {
      views,
      status,
      summary: summary.slice(0, 240),
      ...(pages.length > 0 ? { pages } : {}),
      ...(failed ? { reason: (lastError ?? "The browser task couldn't finish.").slice(0, 300) } : {}),
    })
  }
  return activities
}
