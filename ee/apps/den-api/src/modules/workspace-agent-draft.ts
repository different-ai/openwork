import { isDeepStrictEqual } from "node:util"
import { extensionPin } from "@openwork/types/extensions"
import { pathOf, permits, workspaceData, workspaceState, type Rules } from "@openwork/types/extension-workspace"
import { z } from "zod"

const key = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const identifier = z.string().min(1).max(160).regex(/^[^\s\p{Cc}]+$/u)
const selection = z.strictObject({
  workspaceId: z.uuidv4(), workspaceRevision: z.int().positive(),
  collection: key, rowId: z.uuidv4(), rowRevision: z.int().positive(),
  range: z.strictObject({ unit: z.enum(["frame", "millisecond", "character"]), start: z.int().nonnegative(), endExclusive: z.int().positive() })
    .refine(range => range.start < range.endExclusive).optional(),
})
const subject = z.strictObject({
  organizationId: identifier, userId: identifier, memberId: identifier, actorId: identifier, sessionId: identifier,
  release: extensionPin.pick({ id: true, revision: true, digest: true }), selection,
})
const mention = subject.extend({ effect: z.literal("reference-selection") })
const binding = subject.extend({ action: key, effect: z.literal("create-draft"), destination: key })
const fieldTypes = { text: z.string().max(8192), number: z.number(), boolean: z.boolean() }
const declaration = z.strictObject({
  name: key, effect: z.literal("create-draft"), destination: key,
  fields: z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,47}$/), z.enum(["text", "number", "boolean"])),
})

function argumentsFor(raw: unknown) {
  const action = declaration.parse(raw)
  const entries = Object.entries(action.fields)
  const reserved = ["sourceId", "sourceRevision", "rangeUnit", "rangeStart", "rangeEndExclusive"]
  if (!entries.length || entries.length > 24 - reserved.length || entries.some(([name]) =>
    reserved.includes(name) || !workspaceData.safeParse({ [name]: true }).success)) {
    throw new Error("Invalid draft fields")
  }
  const schema = z.strictObject(Object.fromEntries(entries.map(([name, type]) => [name, fieldTypes[type]])))
  return { action, schema }
}

export function draftInputSchema(raw: unknown) {
  return z.toJSONSchema(argumentsFor(raw).schema)
}

type Current = {
  organizationId: string; userId: string; memberId: string; extensionId: string; digest: string; releaseRevision: number
  scope: { workspaceId: string }; space: { revision: number; state: unknown }; rules: Rules
  ask: boolean; extract: boolean
}

type Chat = { kind: "agent"; actorId: string; sessionId: string; selection: z.input<typeof selection> }

function deny(): never { throw new Error("Selection unavailable") }

function selectedRow(room: Current, chat: Chat) {
  if (chat.kind !== "agent" || !room.ask || chat.actorId === room.memberId || chat.actorId === room.userId) deny()
  const current = subject.parse({
    organizationId: room.organizationId, userId: room.userId, memberId: room.memberId,
    actorId: chat.actorId, sessionId: chat.sessionId, selection: chat.selection,
    release: { id: room.extensionId, revision: room.releaseRevision, digest: room.digest },
  })
  const selected = current.selection
  if (selected.workspaceId !== room.scope.workspaceId || selected.workspaceRevision !== room.space.revision) deny()
  const state = workspaceState.parse(room.space.state)
  const source = state.rows.find(row => row.id === selected.rowId)
  if (!source || source.parent?.length || source.collection !== selected.collection || source.revision !== selected.rowRevision ||
    state.sources?.[source.id]?.length || !state.agentRules) deny()
  const policies = [room.rules, state.agentRules]
  if (!policies.every(rules => permits(rules, pathOf(source), "read"))) deny()
  return { current, state, source, policies }
}

export function resolveSelectionReference(room: Current, chat: Chat, liveConsent: unknown) {
  const { current } = selectedRow(room, chat)
  const expected = mention.parse({ ...current, effect: "reference-selection" })
  if (!isDeepStrictEqual(mention.parse(liveConsent), expected)) deny()
  return current.selection
}

export function stageAgentDraft(room: Current, chat: Chat, releaseAction: unknown, liveGrant: unknown, input: unknown) {
  const { current: scope, state, source, policies } = selectedRow(room, chat)
  if (!room.extract || state.pending) deny()
  const { action, schema } = argumentsFor(releaseAction)
  const current = binding.parse({ ...scope, action: action.name, effect: action.effect, destination: action.destination })
  if (!isDeepStrictEqual(binding.parse(liveGrant), current)) deny()
  const id = crypto.randomUUID()
  const target = ["data", action.destination]
  for (const rules of policies) {
    if (!permits(rules, target, "create") || !permits(rules, [...target, id], "create")) deny()
  }
  const { range } = scope.selection
  const data = workspaceData.parse({ ...schema.parse(input), sourceId: source.id, sourceRevision: source.revision,
    ...(range && { rangeUnit: range.unit, rangeStart: range.start, rangeEndExclusive: range.endExclusive }) })
  state.rows.push({ id, by: room.memberId, origin: "agent", collection: action.destination, revision: room.space.revision + 1, data })
  state.sources = { ...state.sources, [id]: [source.id] }
  return { state: workspaceState.parse(state), attribution: { ...current, draftId: id } }
}
