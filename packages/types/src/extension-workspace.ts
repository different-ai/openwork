import { z } from "zod"
export type { WorkspaceHooks, Workspace, Fields, Row, SharedAgent, Collection, GuestLink } from "./workspace-api"

const id = z.uuidv4().toLowerCase()
const memberId = z.string().regex(/^om_[0-7][0-9a-hjkmnp-tv-z]{25}$/)
const safeText = z.string().regex(/^[^\ud800-\udfff\u0000]*$/u)
const title = safeText.trim().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const revision = z.int().positive().max(0xffff_ffff)
const field = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/)
  .refine(key => !Object.hasOwn(Object.prototype, key) && key !== "prototype" && key !== "toJSON")
export const workspaceData = z.record(field, z.union([safeText.max(8192), z.number(), z.boolean(), z.null()]))
  .refine(value => Object.keys(value).length > 0 && Object.keys(value).length <= 24 && JSON.stringify(value).length <= 12_288)
export const workspaceRole = z.enum(["admin", "editor", "participant", "viewer"])
const assignable = workspaceRole.exclude(["admin"])
const collection = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const email = z.email().max(255).toLowerCase()
const label = safeText.max(255)
const cursor = z.string().regex(/^[0-9a-f]{64}$/)
const space = { workspaceId: id }
const edit = { ...space, revision }
const model = z.string().regex(/^gwm_[a-zA-Z0-9_-]{1,236}$/)
const modelChoice = z.strictObject({ id: model, name: label })
const read = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list") }),
  z.strictObject({ op: z.literal("sync"), ...space, cursor: cursor.optional(), present: z.boolean() }),
  z.strictObject({ op: z.literal("models"), ...space }),
])
const change = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), ...space, name: title }),
  z.strictObject({ op: z.literal("put"), ...space, collection, id, expected: z.int().nonnegative(), data: workspaceData }),
  z.strictObject({ op: z.literal("remove"), ...space, collection, id, expected: revision }),
  z.strictObject({ op: z.literal("share"), ...edit, email, role: assignable }),
  z.strictObject({ op: z.literal("revoke"), ...edit, memberId }),
  z.strictObject({ op: z.literal("invite"), ...edit, email, collection }),
  z.strictObject({ op: z.literal("withdraw"), ...edit, id }),
  z.strictObject({ op: z.literal("stop"), ...space, turnId: id }),
  z.strictObject({ op: z.literal("delete"), ...edit }),
])
const send = z.strictObject({ op: z.literal("send"), ...edit, model, message: safeText.trim().min(1).max(2400), collect: collection.optional() })
export const workspaceOperation = z.discriminatedUnion("op", [...read.options, ...change.options, send])
export const workspaceRequest = z.strictObject({ memberId, operation: workspaceOperation })
export const workspaceRead = workspaceRequest.extend({ operation: read })
export const workspaceChange = workspaceRequest.extend({ operation: change })
export const workspaceTurn = workspaceRequest.extend({ operation: send })

export function workspaceEndpoint(input: WorkspaceOperation) {
  switch (input.op) {
    case "list": case "sync": case "models": return "/workspaces/read"
    case "send": return "/workspaces/turns"
    default: return "/workspaces"
  }
}

export const workspaceRecord = z.strictObject({
  id, collection, revision, data: workspaceData, by: memberId, origin: z.enum(["member", "agent"]),
})
const prompt = z.strictObject({ id, by: memberId, message: safeText.max(2400), model })
const turn = prompt.extend({ reply: safeText.max(8192) })
const pending = prompt.extend({ expiresAt: z.iso.datetime() })
export const workspaceState = z.strictObject({
  rows: z.array(workspaceRecord).max(500), turns: z.array(turn).max(40), pending: pending.nullable(),
})
const resource = z.strictObject({ id, name: title, role: workspaceRole, revision })
const person = z.strictObject({ memberId, name: label, role: workspaceRole })
const guest = z.strictObject({ id, email, collection, expiresAt: z.iso.datetime(), url: z.url() })
export const workspaceSnapshot = resource.extend({
  ...workspaceState.shape,
  members: z.array(person).max(100),
  guests: z.array(guest).max(16),
  externalSharing: z.boolean(),
})
export const workspaceGuestView = z.strictObject({
  name: title, collection, cursor, rows: z.array(z.strictObject({ id, data: workspaceData })).max(500),
})
export const workspaceGuestResponse = z.union([workspaceGuestView, workspaceGuestView.pick({ cursor: true })])
export const workspaceResult = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("index"), spaces: z.array(resource).max(200) }),
  z.strictObject({ kind: z.literal("models"), models: z.array(modelChoice).max(512) }),
  z.strictObject({ kind: z.literal("sync"), revision, cursor, snapshot: workspaceSnapshot.optional(), online: z.array(memberId).max(100) }),
  z.strictObject({ kind: z.literal("saved"), id, revision }),
])
export type WorkspaceOperation = z.infer<typeof workspaceOperation>
export type WorkspaceResult = z.infer<typeof workspaceResult>
export type WorkspaceState = z.infer<typeof workspaceState>
export type WorkspaceSnapshot = z.infer<typeof workspaceSnapshot>
export type WorkspaceRole = z.infer<typeof workspaceRole>
export type WorkspaceGuestView = z.infer<typeof workspaceGuestView>
