import { z } from "zod"
import { liveRead, liveSession } from "@openwork/types/workspace-realtime"
export * from "@openwork/types/workspace-realtime"
import { guestProgram } from "@openwork/types/extensions"
import { agentRules, externalRules, resourceKey, resourceRule, resourceRules, resourcePath } from "@openwork/types/resource-access"
export * from "@openwork/types/resource-access"
export type { WorkspaceHooks, Workspace, WorkspaceConnection, Presence, Fields, Row, Teammate, SharedAgent, Collection, GuestLink, GuestPageProps, GuestRecord, Path, Action } from "./workspace-api.js"

const id = z.uuidv4().toLowerCase()
const memberId = z.string().regex(/^om_[0-7][0-9a-hjkmnp-tv-z]{25}$/)
const safeText = z.string().regex(/^[^\ud800-\udfff\u0000]*$/u)
const title = safeText.trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const revision = z.int().positive().max(0xffff_ffff)
const field = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/)
  .refine(key => !Object.hasOwn(Object.prototype, key) && key !== "prototype" && key !== "toJSON")
export const workspaceData = z.record(field, z.union([safeText.max(8192), z.number(), z.boolean(), z.null()]))
  .refine(value => Object.keys(value).length > 0 && Object.keys(value).length <= 24 && JSON.stringify(value).length <= 12_288)
export const workspaceRole = z.enum(["admin", "editor", "participant", "viewer", "limited"])
const assignable = workspaceRole.exclude(["admin", "limited"])
const teamId = z.string().regex(/^tem_[0-7][0-9a-hjkmnp-tv-z]{25}$/)
const parent = z.array(resourceKey).max(13).optional()
const lifetime = z.enum(["1d", "7d", "30d"])
const collection = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
export const workspaceCollectionPath = resourcePath.min(2).max(15)
  .refine(path => path[0] === "data" && collection.safeParse(path.at(-1)).success)
const email = z.email().max(255).toLowerCase()
const label = safeText.max(255)
const cursor = z.string().regex(/^[0-9a-f]{64}$/)
const space = { workspaceId: id }
const edit = { ...space, revision }
const model = z.string().regex(/^gwm_[a-zA-Z0-9_-]{1,236}$/)
const teammate = z.strictObject({ memberId, name: label, email, assigned: z.boolean() })
const count = z.int().nonnegative().max(500)
const accessReport = z.strictObject({
  source: z.enum(["direct", "teams", "blocked", "none", "unassigned", "unavailable"]),
  role: workspaceRole.optional(), teams: z.array(label).max(16),
  total: count, read: count, update: count, remove: count,
  ask: z.boolean(), assistant: count, assistantPeople: z.boolean(),
})
const modelChoice = z.strictObject({ id: model, name: label })
const inviteApp = z.strictObject({ op: z.literal("inviteApp"), email, resources: externalRules, expiresIn: lifetime })
const guestAccess = z.strictObject({ op: z.literal("guestAccess"), id, resources: externalRules })
const invite = z.strictObject({ op: z.literal("invite"), email, collection })
const invitation = z.discriminatedUnion("op", [inviteApp, guestAccess, invite])
const read = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("sync"), ...space, cursor: cursor.optional(), present: z.boolean() }),
  z.strictObject({ op: z.literal("models"), ...space }),
  z.strictObject({ op: z.literal("people"), ...space }),
  z.strictObject({ op: z.literal("teamOptions"), ...space }),
  z.strictObject({ op: z.literal("explain"), ...edit, target: memberId, recordId: id.optional() }),
  z.strictObject({ op: z.literal("previewGuest"), ...edit, invitation }),
])
const change = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), ...space, name: title }),
  z.strictObject({ op: z.literal("put"), ...space, collection, parent, id, expected: z.int().nonnegative(), data: workspaceData }),
  z.strictObject({ op: z.literal("remove"), ...space, collection, parent, id, expected: revision }),
  z.strictObject({ op: z.literal("share"), ...edit, email, role: assignable }),
  z.strictObject({ op: z.literal("grant"), ...edit, email, resources: resourceRules }),
  z.strictObject({ op: z.literal("team"), ...edit, teamId, resources: resourceRules.nullable() }),
  z.strictObject({ op: z.literal("agentAccess"), ...edit, resources: agentRules.nullable() }),
  inviteApp.extend({ ...edit, replace: id.optional() }),
  guestAccess.extend(edit),
  z.strictObject({ op: z.literal("revoke"), ...edit, memberId }),
  invite.extend({ ...edit, replace: id.optional() }),
  z.strictObject({ op: z.literal("withdraw"), ...edit, id }),
  z.strictObject({ op: z.literal("stop"), ...space, turnId: id }),
  z.strictObject({ op: z.literal("delete"), ...edit }),
])
export const workspaceSelection = z.array(z.strictObject({ id, revision })).min(1).max(500)
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length)
const send = z.strictObject({
  op: z.literal("send"), ...edit, model, message: safeText.trim().min(1).max(2400),
  collect: collection.optional(), records: workspaceSelection.optional(),
})
export const workspaceOperation = z.discriminatedUnion("op", [...read.options, ...change.options, send])
export const workspaceRequest = z.strictObject({ memberId, operation: workspaceOperation })
export const workspaceRead = workspaceRequest.extend({ operation: read, live: liveRead.optional() })
export const workspaceChange = workspaceRequest.extend({ operation: change })
export const workspaceTurn = workspaceRequest.extend({ operation: send })

export function workspaceEndpoint(input: WorkspaceOperation) {
  switch (input.op) {
    case "list": case "sync": case "models": case "people": case "teamOptions": case "explain": case "previewGuest": return "/workspaces/read"
    case "send": return "/workspaces/turns"
    default: return "/workspaces"
  }
}

export const workspaceRecord = z.strictObject({
  id, parent, collection, revision, data: workspaceData, by: z.union([memberId, z.string().regex(/^guest_[a-f0-9-]{36}$/)]), origin: z.enum(["member", "agent", "guest"]),
})
const prompt = z.strictObject({ id, by: memberId, message: safeText.max(2400), model })
const turn = prompt.extend({ reply: safeText.max(8192) })
export const workspaceInputLimit = 96 * 1024

export function selectedRecords(rows: z.infer<typeof workspaceRecord>[], refs: z.infer<typeof workspaceSelection>) {
  const available = new Map(rows.map(row => [row.id, row]))
  const selected = []
  for (const { id, revision } of refs) {
    const row = available.get(id)
    if (!row || row.revision !== revision) return null
    selected.push(row)
  }
  return selected
}

export function workspaceInput(input: {
  workspace: string; members: { memberId: string; name: string }[]
  records: z.infer<typeof workspaceRecord>[]; history: z.infer<typeof turn>[]
  requester: string; request: string
}) {
  const prompt = JSON.stringify(input)
  return { prompt, bytes: new TextEncoder().encode(prompt).byteLength }
}

const pending = prompt.extend({ expiresAt: z.iso.datetime() })
const visibleState = z.strictObject({
  rows: z.array(workspaceRecord).max(500), turns: z.array(turn).max(40), pending: pending.nullable(),
})
export const workspaceState = visibleState.extend({
  retired: z.array(id).max(8192).optional(),
  agentRules: agentRules.optional(),
  sources: z.record(id, z.array(z.union([id, z.literal("people")])).max(501)).optional(),
})
const resource = z.strictObject({ id, name: title, role: workspaceRole, revision })
const person = z.strictObject({ memberId, name: label, role: workspaceRole, resources: resourceRules.optional() })
const guest = z.strictObject({ id, email, collection: z.union([collection, z.literal("@app")]), expiresAt: z.iso.datetime(), url: z.url(), resources: externalRules.optional() })
export const workspaceSnapshot = resource.extend({
  ...visibleState.shape,
  resources: z.array(resourceRule).max(1024).optional(),
  teams: z.array(z.strictObject({ teamId, resources: resourceRules })).max(16).optional(),
  agentAccess: agentRules.optional(),
  members: z.array(person).max(100),
  guests: z.array(guest).max(16),
  externalSharing: z.boolean(),
})
export const workspacePatch = z.strictObject({
  from: revision, retainPresence: z.literal(true).optional(),
  rows: z.array(z.union([workspaceRecord, z.strictObject({ id, revision })])).max(500),
})
export type WorkspacePatch = z.infer<typeof workspacePatch>

export function applyWorkspacePatch(previous: WorkspaceSnapshot, revision: number, patch: WorkspacePatch): WorkspaceSnapshot | undefined {
  if (previous.revision !== patch.from || revision < patch.from) return
  const known = new Map(previous.rows.map(row => [row.id, row]))
  const ids = new Set<string>()
  const rows: WorkspaceSnapshot["rows"] = []
  for (const ref of patch.rows) {
    const row = "data" in ref ? ref : known.get(ref.id)
    if (!row || row.revision !== ref.revision || row.revision > revision || ids.has(row.id)) return
    rows.push(row)
    ids.add(row.id)
  }
  return { ...previous, revision, rows }
}

export const appGrant = z.strictObject({ digest: cursor, resources: externalRules, actor: id })
export const guestPage = z.strictObject({
  name: title,
  rows: z.array(z.strictObject({
    id, revision, collection, path: resourcePath, data: workspaceData, canUpdate: z.boolean(), canDelete: z.boolean(),
  })).max(500),
  creatable: z.array(resourcePath).max(600),
})
export const guestOpen = z.strictObject({ name: label, version: label, program: guestProgram })
export const guestRead = z.strictObject({ cursor, live: liveSession.optional(), page: guestPage.optional() })
export const guestWrite = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), path: workspaceCollectionPath, data: workspaceData }),
  z.strictObject({ op: z.literal("update"), id, expected: revision, data: workspaceData }),
  z.strictObject({ op: z.literal("delete"), id, expected: revision }),
])
export type GuestWrite = z.infer<typeof guestWrite>
export type GuestPage = z.infer<typeof guestPage>
export const workspaceGuestView = z.strictObject({
  name: title, collection, cursor, rows: z.array(z.strictObject({ id, data: workspaceData })).max(500),
})
export const workspaceGuestResponse = z.union([
  workspaceGuestView.extend({ live: liveSession.optional() }),
  workspaceGuestView.pick({ cursor: true }).extend({ live: liveSession.optional() }),
])
export const workspaceResult = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("index"), live: liveSession.optional(), spaces: z.array(resource).max(200) }),
  z.strictObject({ kind: z.literal("models"), models: z.array(modelChoice).max(512) }),
  z.strictObject({ kind: z.literal("people"), people: z.array(teammate).max(500) }),
  z.strictObject({ kind: z.literal("teamOptions"), teams: z.array(z.strictObject({ teamId, name: label })).max(500).nullable() }),
  z.strictObject({ kind: z.literal("access"), report: accessReport }),
  z.strictObject({ kind: z.literal("guestPreview"), preview: z.strictObject({
    mode: z.enum(["collection", "app"]), email, sponsor: z.strictObject({ memberId, name: label }),
    revision, expiresAt: z.iso.datetime(), replace: id.optional(), ended: z.int().nonnegative().max(16), page: guestPage,
  }) }),
  z.strictObject({
    kind: z.literal("sync"), revision, cursor, snapshot: workspaceSnapshot.optional(), online: z.array(memberId).max(100),
    live: liveSession.optional(), layout: cursor.optional(), patch: workspacePatch.optional(), presence: cursor.optional(),
    legacyUntil: z.int().positive().optional(),
    activity: z.array(z.strictObject({ memberId, idle: z.boolean(), editing: id.optional(), typing: z.boolean().optional() })).max(100).optional(),
  }),
  z.strictObject({ kind: z.literal("saved"), id, revision }),
])
export type WorkspaceOperation = z.infer<typeof workspaceOperation>
export type WorkspaceResult = z.infer<typeof workspaceResult>
export type WorkspaceState = z.infer<typeof workspaceState>
export type WorkspaceSnapshot = z.infer<typeof workspaceSnapshot>
export type WorkspaceRole = z.infer<typeof workspaceRole>
export type WorkspaceGuestView = z.infer<typeof workspaceGuestView>
export type { RecordRef, PreparedQuestion, QuestionOptions } from "./workspace-api.js"
export type { AccessReport, SharingProps, TeamOption } from "./workspace-api.js"
export type { GuestPreview, GuestReviewProps } from "./workspace-api.js"
