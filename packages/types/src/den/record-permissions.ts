import { z } from "zod"
import { personalAgentPersonSchema } from "@openwork/types/den/personal-agents"

const idSchema = z.string().trim().min(1).max(160)
const timestampSchema = z.string().datetime({ offset: true })
const kindPattern = /^[a-z][a-z_]{0,31}$/
const referenceIdPattern = /^[A-Za-z0-9_-]{1,160}$/

const recordDescription = "Which record: its kind, its id and, when the permission is about one part of it, the part. Only agent records are supported for now: the agent itself (its name) or its brief, routines or memory. History is read-only."
const whoDescription = "Who the permission is for: a member, a team or an agent."
const asksFirstDescription = "Require approval for this write even when the tool has a standing Allow rule."
const onceDescription = "Skips asking one time, then it is used up."
const expiresAtDescription = "Stops skipping at this time."

export const recordReferenceSchema = z.object({
  kind: z.string().regex(kindPattern),
  id: z.string().min(1).max(160),
  part: z.string().regex(kindPattern).optional(),
}).strict().describe(recordDescription).meta({ ref: "RecordReference" })
export type RecordReference = z.infer<typeof recordReferenceSchema>

export const recordPermissionWhoKindSchema = z.enum(["member", "team", "agent"]).meta({ ref: "RecordPermissionWhoKind" })
export type RecordPermissionWhoKind = z.infer<typeof recordPermissionWhoKindSchema>

export const recordPermissionWhoSchema = z.object({
  kind: recordPermissionWhoKindSchema,
  id: z.string().min(1).max(160),
}).strict().describe(whoDescription).meta({ ref: "RecordPermissionWho" })
export type RecordPermissionWho = z.infer<typeof recordPermissionWhoSchema>

export const recordPermissionAccessSchema = z.enum(["write"], { error: "Only write permissions are supported." }).meta({ ref: "RecordPermissionAccess" })
export type RecordPermissionAccess = z.infer<typeof recordPermissionAccessSchema>

export const recordPermissionSourceSchema = z.enum(["starter", "person", "approval"])
  .describe("Where the row came from: the starter rows every new agent gets, a person, or an approval.")
  .meta({ ref: "RecordPermissionSource" })
export type RecordPermissionSource = z.infer<typeof recordPermissionSourceSchema>

export const recordPermissionSchema = z.object({
  id: idSchema,
  record: z.object({
    kind: z.string(),
    id: idSchema,
    part: z.string().nullable(),
    name: z.string().max(255),
  }).describe(recordDescription),
  who: z.object({
    kind: recordPermissionWhoKindSchema,
    id: idSchema,
    name: z.string().max(255),
  }).describe(whoDescription),
  access: recordPermissionAccessSchema,
  asksFirst: z.boolean().describe(asksFirstDescription),
  once: z.boolean().describe(onceDescription),
  expiresAt: timestampSchema.nullable().describe(expiresAtDescription),
  source: recordPermissionSourceSchema,
  createdBy: personalAgentPersonSchema.nullable(),
  createdAt: timestampSchema,
}).meta({ ref: "RecordPermission" })
export type RecordPermission = z.infer<typeof recordPermissionSchema>

export const recordPermissionListSchema = z.object({
  permissions: z.array(recordPermissionSchema),
}).meta({ ref: "RecordPermissionList" })
export type RecordPermissionList = z.infer<typeof recordPermissionListSchema>

export const recordPermissionResponseSchema = z.object({
  permission: recordPermissionSchema,
}).meta({ ref: "RecordPermissionResponse" })
export type RecordPermissionResponse = z.infer<typeof recordPermissionResponseSchema>

export const grantRecordPermissionSchema = z.object({
  record: recordReferenceSchema,
  who: recordPermissionWhoSchema,
  access: recordPermissionAccessSchema,
  asksFirst: z.boolean().optional().describe(asksFirstDescription),
  once: z.boolean().optional().describe(onceDescription),
  expiresAt: timestampSchema.optional().describe(expiresAtDescription),
}).strict().meta({ ref: "GrantRecordPermission" })
export type GrantRecordPermission = z.infer<typeof grantRecordPermissionSchema>

export const resetRecordPermissionsSchema = z.object({
  record: z.object({ kind: z.string().regex(kindPattern), id: z.string().min(1).max(160) }).strict(),
}).strict().meta({ ref: "ResetRecordPermissions" })
export type ResetRecordPermissions = z.infer<typeof resetRecordPermissionsSchema>

export const listRecordPermissionsQuerySchema = z.object({
  record: z.string().min(1).max(240).optional()
    .describe("A record as text: kind, a colon, the id, and optionally a slash and a part. For example agent:pga_123 or agent:pga_123/routines."),
  for: z.string().min(1).max(240).optional()
    .describe("Who as text: kind, a colon and the id. For example agent:pga_123."),
}).strict()
export type ListRecordPermissionsQuery = z.infer<typeof listRecordPermissionsQuerySchema>

export function formatRecordReference(record: { kind: string; id: string; part?: string | null }): string {
  const reference = `${record.kind}:${record.id}`
  return record.part == null ? reference : `${reference}/${record.part}`
}

export function parseRecordReference(text: string): RecordReference | null {
  const [kind, target, extraTarget] = text.split(":")
  if (!kind || !kindPattern.test(kind) || !target || extraTarget !== undefined) return null
  const [id, part, extraPart] = target.split("/")
  if (!id || !referenceIdPattern.test(id) || extraPart !== undefined) return null
  if (part === undefined) return { kind, id }
  return kindPattern.test(part) ? { kind, id, part } : null
}

export function formatWhoReference(who: { kind: string; id: string }): string {
  return `${who.kind}:${who.id}`
}

export function parseWhoReference(text: string): RecordPermissionWho | null {
  const reference = parseRecordReference(text)
  if (!reference || reference.part !== undefined) return null
  const result = recordPermissionWhoSchema.safeParse(reference)
  return result.success ? result.data : null
}
