import type { LiveRead, LiveSession, WorkspaceSnapshot } from "@openwork/types/extension-workspace"
import { boundedJson } from "../utils/bounded-json.js"
import { countOutcome } from "../observability/outcome-metrics.js"
import { opaque, roster, sign, type Control, type Grant } from "./workspace-ticket.js"

type Scope = { organizationId: string; extensionId: string; workspaceId?: string }
type Actor = { memberId: string; sessionId: string; revision: number; digest: string; audience: "member" | "guest"; until: number }
type Observation = { memberId: string; idle: boolean; editing?: string; typing?: boolean }
type Session = { live: LiveSession; activity?: Observation[] }
export type RoomProvider = {
  subscribe(scope: Scope, actor: Actor, input: LiveRead, view?: { snapshot: WorkspaceSnapshot; present: boolean }): Promise<Session>
  notify(scope: Scope, refreshIndex: boolean): Promise<void>
}

export function countWorkspace(outcome: string) {
  countOutcome("openwork.den.workspace.sync", { outcome })
}

export function workspaceProvider(): RoomProvider | undefined {
  const origin = URL.parse(process.env.OPENWORK_WORKSPACE_ROOM_URL ?? "")
  const key = process.env.OPENWORK_WORKSPACE_ROOM_KEY ?? ""
  if (!origin || !key || key.length < 32 || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") return
  if (origin.protocol !== "https:" && !(origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))) return
  const endpoint = new URL("/v1/workspace", origin)
  const url = endpoint.href.replace(/^http/, "ws")
  const roomOf = (s: Scope) => opaque(key, ["installation", s.organizationId, s.extensionId])
  const topicOf = (room: string, s: Scope) => s.workspaceId ? opaque(key, ["workspace", room, s.workspaceId]) : "index"

  async function call(operation: Control) {
    const response = await fetch(endpoint, {
      method: "POST", headers: { authorization: "Bearer " + sign(key, operation) },
      signal: AbortSignal.timeout(2000), redirect: "error",
    })
    if (response.status !== (operation.op === "roster" ? 200 : 204)) {
      await response.body?.cancel()
      throw new Error("Workspace room unavailable")
    }
    return response
  }

  return {
    async notify(scope, index) {
      const room = roomOf(scope)
      await call({ op: "invalidate", room, topic: scope.workspaceId ? topicOf(room, scope) : undefined, index })
    },
    async subscribe(scope, actor, input, view) {
      const room = roomOf(scope)
      const topic = topicOf(room, scope)
      const { audience, until } = actor
      const subject = opaque(key, [room, topic, audience, actor.memberId, actor.sessionId, actor.revision, actor.digest, input.connection ?? ""])
      const viewer = (id: string) => opaque(key, ["viewer", room, topic, audience, id])
      const record = (id: string) => opaque(key, ["record", room, topic, id])
      const grant: Grant = { op: "join", room, topic, subject, viewer: viewer(actor.memberId), audience, challenge: input.challenge, until }
      let activity: Observation[] | undefined
      if (view && audience === "member") {
        const { snapshot, present } = view
        const editing = present && input.editing && snapshot.rows.find(row => row.id === input.editing)
        grant.presence = { idle: !present, ...(editing && { editing: record(editing.id), typing: input.typing === true }) }
        const response = await call({ op: "roster", room, topic })
        const rosterEntries = roster.parse(await boundedJson(response, 128 * 1024))
        const otherTabs = input.connection ? rosterEntries.filter(seat => seat.subject !== subject) : rosterEntries
        const joined = input.challenge || otherTabs.length !== rosterEntries.length
        const seats = joined ? [...otherTabs, { viewer: grant.viewer, ...grant.presence }] : otherTabs
        const people = new Map(snapshot.members.map(person => [viewer(person.memberId), person.memberId]))
        const rows = seats.some(seat => seat.editing) ? new Map(snapshot.rows.map(row => [record(row.id), row.id])) : null
        const active = new Map<string, Observation>()
        for (const seat of seats) {
          const memberId = people.get(seat.viewer)
          if (!memberId) continue
          const id = seat.editing && rows?.get(seat.editing)
          const previous = active.get(memberId)
          if (previous && (seat.idle || !previous.idle && !id)) continue
          active.set(memberId, { memberId, idle: seat.idle, ...(id && { editing: id, typing: seat.typing === true }) })
        }
        activity = [...active.values()]
      }
      return { live: { v: 1, url, proof: sign(key, grant), until }, activity }
    },
  }
}
