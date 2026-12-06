import type { OrgSnapshot } from "./model.ts"

export const GRAPH_RPC_ID = "openwork.graph"

export type GraphAvailability = "ready" | "off" | "signed_out" | "error"

export interface GraphStatusResult {
  readonly status: GraphAvailability
}

export interface GraphSnapshotResult {
  readonly status: GraphAvailability
  readonly snapshot?: OrgSnapshot
  readonly partial?: readonly string[]
  readonly message?: string
}

const text = { type: "string" } as const
const nullableText = { type: ["string", "null"] } as const
const flag = { type: "boolean" } as const
const textList = { type: "array", items: text } as const
const facts = { type: "array", items: { type: "array", items: text, minItems: 2, maxItems: 2 } } as const
const availability = { type: "string", enum: ["ready", "off", "signed_out", "error"] } as const

function shape<Properties extends Record<string, unknown>>(properties: Properties, optional: readonly string[] = []) {
  return {
    type: "object",
    properties,
    required: Object.keys(properties).filter((key) => !optional.includes(key)),
    additionalProperties: false,
  } as const
}

function list<Item>(items: Item) {
  return { type: "array", items } as const
}

const audience = shape({ everyone: flag, teamIds: textList, memberIds: textList })
const shared = shape({ id: text, name: text, audience, facts }, ["facts"])

const snapshot = shape({
  org: shape({ id: text, name: text }),
  viewerMemberId: nullableText,
  members: list(shape({ id: text, name: text, email: text, role: text, teamIds: textList })),
  teams: list(shape({ id: text, name: text })),
  invitations: list(shape({ id: text, email: text, teamIds: textList })),
  agents: list(shape({ id: text, name: text, ownerMemberId: nullableText, paused: flag, connectorIds: textList, audience, facts }, ["facts"])),
  connectors: list(shared),
  models: list(shared),
  computers: list(shape({ id: text, name: text, ownerMemberId: nullableText, kind: text, state: text, idle: flag })),
  limits: list(shared),
  routines: list(shape({ id: text, name: text, ownerMemberId: nullableText, agentId: nullableText, paused: flag, facts }, ["facts"])),
  permissionSets: list(shared),
})

const empty = shape({})

export const GRAPH_RPC = {
  id: GRAPH_RPC_ID,
  events: {},
  methods: {
    status: { input: empty, output: shape({ status: availability }) },
    snapshot: {
      input: empty,
      output: shape({ status: availability, snapshot, partial: textList, message: text }, ["snapshot", "partial", "message"]),
    },
  },
} as const
