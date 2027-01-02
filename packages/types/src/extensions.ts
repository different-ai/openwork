import { z } from "zod"
import { workspaceFormats } from "@openwork/types/workspace-formats"
export { recordCompatibility } from "@openwork/types/workspace-formats"
import { behaviorLabelKey, modelBehaviorPlan } from "@openwork/types/model-behavior"
export * from "@openwork/types/model-behavior"
export type { Channel, OpenChannel } from "./channel-api.js"
export type { MediaAccess, MediaFailure, MediaLease, MediaResult, MediaSourceKind } from "./media-api.js"
import { permissionKeySchema } from "@openwork/types/den/permissions"

export const MAX_EXTENSION_BYTES = 1_048_576
export const MAX_EXTENSION_CODE_BYTES = 786_432
export const MAX_EXTENSIONS = 32
export const EXTENSION_ABI = 1

const slug = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/, "Use lowercase letters, numbers and hyphens, starting with a letter.")
const label = z.string().min(1).max(90).regex(/^[^\p{Cc}\p{Cf}]+$/u).refine(s => s === s.trim())
const version = z.string().max(80).regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/, "Use three numbers, such as 1.0.0.")
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const identifier = z.string().min(1).max(128)
const action = z.string().max(112).regex(/^rpc-[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*@1$/)
const member = { organizationId: identifier, userId: identifier, memberId: identifier }
const bindingPermission = z.enum(["identity.read", "storage.read", "storage.write", "blobs.read", "blobs.write", "models.generate"])
const distinct = (values: readonly string[]) => new Set(values).size === values.length

function validJson(value: unknown) {
  let remaining = 100_000
  function check(input: unknown, depth: number): boolean {
    if (--remaining < 0 || depth > 64) return false
    if (input === null || typeof input === "boolean") return true
    if (typeof input === "string") return !/[\ud800-\udfff]/u.test(input)
    if (typeof input === "number") return Number.isFinite(input)
    if (!input || typeof input !== "object") return false
    if (Array.isArray(input)) return input.length <= remaining && input.every(item => check(item, depth + 1))
    if (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) return false
    return Object.entries(input).every(([key, item]) =>
      !Object.hasOwn(Object.prototype, key) && key !== "prototype" && key !== "toJSON" &&
      check(item, depth + 1))
  }
  return check(value, 0)
}

const jsonObject = z.preprocess(value => validJson(value) ? value : null, z.record(z.string(), z.unknown()))

export const extensionVariant = z.strictObject({
  id: z.literal("persistent"),
  behavior: z.literal("openai.responses.persistent"),
  model: z.literal("gpt-6.3-astra"),
  deadline: z.literal("24h"),
})
export type ModelVariant = z.infer<typeof extensionVariant>

export const modelRoute = z.strictObject({
  gatewayProviderId: z.string().regex(/^ipr_[0-7][0-9a-hjkmnp-tv-z]{25}$/),
  modelGroupId: z.string().regex(/^gmg_[0-7][0-9a-hjkmnp-tv-z]{25}$/),
  credentialSetId: z.string().regex(/^gcs_[0-7][0-9a-hjkmnp-tv-z]{25}$/),
  modelId: z.literal("gpt-6.3-astra"),
  endpoint: z.literal("https://api.openai.com/v1/responses"),
})
const behaviorPermissions = z.array(z.enum(["models.request.modify", "sessions.schedule"])).min(1).max(2).refine(distinct)
const plans = z.array(modelBehaviorPlan).min(1).max(8).refine(items => distinct(items.map(item => item.id))
  && distinct(items.map(item => behaviorLabelKey(item.label))))

const workspacePermissions = z.array(z.enum([
  "workspace.read", "workspace.write", "workspace.share", "workspace.guests", "workspace.app", "workspace.presence", "workspace.agent",
])).min(1).max(7).refine(distinct).refine(keys =>
  keys.includes("workspace.read") && (!keys.includes("workspace.app") || keys.includes("workspace.guests")) && (!keys.includes("workspace.guests") || keys.includes("workspace.share")),
  "Include workspace.read. Use workspace.guests with workspace.share, and workspace.app with workspace.guests.")

export const extensionOffers = z.strictObject({
  functions: z.array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/)).min(1).max(128).refine(distinct).optional(),
  channels: z.array(z.strictObject({ id: slug, control: z.boolean() })).min(1).max(16)
    .refine(items => distinct(items.map(item => item.id))).optional(),
  machines: z.array(z.strictObject({
    id: slug, label: label.max(60),
    tools: z.array(z.enum(["read", "write", "edit", "glob", "grep", "shell"])).min(1).max(6).refine(distinct),
  })).min(1).max(8).refine(items => distinct(items.map(item => item.id))).optional(),
}).refine(value => Boolean(value.functions || value.channels || value.machines))

export const servicePermission = z.string().max(150).regex(
  /^(?:service\.[a-z][a-z0-9-]{0,63}\.[a-z][a-zA-Z0-9]{0,63}|channel\.[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}\.(?:watch|control))$/,
  "Name one function or channel, such as service.my-service.readItem or channel.my-service.view.watch.",
)
const servicePermissions = z.array(servicePermission).min(1).max(128).refine(distinct).refine(keys =>
  keys.every(key => !key.startsWith("channel.") || !key.endsWith(".control") || keys.includes(key.slice(0, -7) + "watch")))

const permissionPurpose = z.string().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).refine(s => s === s.trim())

const guideText = z.string().min(1).max(3072).regex(/^[^\p{Cf}\ud800-\udfff]*$/u)
  .refine(text => !/[\p{Cc}]/u.test(text.replaceAll("\n", "")) && text === text.trim())
const guideTitle = z.strictObject({ id: slug, title: label })
const guideSection = guideTitle.extend({
  body: guideText, examples: z.array(guideText.max(360)).min(1).max(3).optional(),
}).refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= 4096)
const guide = z.strictObject({
  sections: z.array(guideSection).min(1).max(12).refine(values => distinct(values.map(item => item.id))),
}).refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= 16_384)

export const extensionManifest = z.strictObject({
  format: z.literal(1),
  id: slug,
  name: label,
  version,
  guide: guide.optional(),
  permissions: z.array(bindingPermission).max(6).refine(distinct),
  requiredPermissions: z.array(permissionKeySchema).max(64).refine(distinct),
  variants: z.array(extensionVariant).length(1).optional(),
  behaviors: plans.optional(),
  behaviorPermissions: behaviorPermissions.optional(),
  workspacePermissions: workspacePermissions.optional(),
  workspaceFormats: workspaceFormats.optional(),
  systemPermissions: z.partialRecord(z.enum(["accessibility", "screenRecording"]), permissionPurpose)
    .refine(value => Object.keys(value).length > 0).optional(),
  media: z.partialRecord(z.enum(["microphone", "camera", "screen", "tabAudio", "appAudio"]), permissionPurpose)
    .refine(value => Object.keys(value).length > 0).optional(),
  servicePermissions: servicePermissions.optional(),
  sessions: permissionPurpose.optional(),
  modelRoute: modelRoute.optional(),
  backend: z.strictObject({
    binding: slug,
    descriptor: jsonObject,
    provides: extensionOffers.optional(),
  }).optional(),
})

export const guestProgram = z.strictObject({
  abi: z.literal(1), sha256: digest, code: z.string().min(1).max(MAX_EXTENSION_CODE_BYTES).regex(/^[^\ud800-\udfff\u0000]+$/u),
})
export const extensionRelease = extensionManifest.extend({
  client: z.strictObject({
    abi: z.literal(EXTENSION_ABI),
    guest: guestProgram.optional(),
    sha256: digest,
    code: z.string().min(1).max(MAX_EXTENSION_CODE_BYTES).regex(/^[^\ud800-\udfff]+$/u),
  }).optional(),
}).refine(value => {
  if (!!value.client?.guest !== !!value.workspacePermissions?.includes("workspace.app")) return false
  if (value.workspaceFormats && !value.workspacePermissions?.includes("workspace.read")) return false
  if ((value.workspacePermissions || value.media || value.systemPermissions || value.sessions) && !value.client) return false
  if (value.servicePermissions && (!value.client || value.servicePermissions.some(key => key.split(".")[1] === value.id))) return false
  const published = value.backend?.provides?.functions
  if (published && !published.every(name => {
    const exports = value.backend?.descriptor.functions
    return Array.isArray(exports) && exports.some(fn => fn?.name === name)
  })) return false
  if (value.modelRoute && !value.variants) return false
  if (!value.behaviors && value.behaviorPermissions) return false
  if (!value.variants && !value.behaviors) return Boolean(value.client || value.backend)
  if (value.client || value.backend || value.permissions.length || value.requiredPermissions.length) return false
  if (!value.behaviors) return true
  const scheduled = value.behaviors.some(item => item.persistent)
  return scheduled === !!value.variants && (!scheduled || value.behaviors.length === 1)
    && !!value.behaviorPermissions?.includes("models.request.modify")
    && scheduled === value.behaviorPermissions.includes("sessions.schedule")
}, "Use a standalone behavior with the exact request and scheduling permissions, or include a client or backend.")
  .refine(value => value.backend ? value.backend.descriptor.id === value.id : value.permissions.length === 0,
    "Check the service identity and requested permissions.")

export const extensionPin = z.strictObject({
  id: slug, name: label, version, revision: z.int().positive(), digest,
  client: z.boolean(),
  actions: z.array(action).max(128).refine(distinct),
})

const guideSource = extensionPin.pick({ id: true, name: true, version: true, revision: true, digest: true })
const guideDetails = { source: guideSource, memberActions: extensionPin.shape.actions }
export const extensionGuideQuery = z.strictObject({
  extensionId: slug.optional(), section: slug.optional(), digest: digest.optional(),
}).refine(input => !!input.extensionId || !(input.section || input.digest))
export const extensionGuideResponse = z.strictObject({
  ...member, result: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("list"), guides: z.array(guideSource).max(MAX_EXTENSIONS) }),
    z.strictObject({ kind: z.literal("outline"), ...guideDetails, sections: z.array(guideTitle).min(1).max(12) }),
    z.strictObject({ kind: z.literal("section"), ...guideDetails, section: guideSection }),
  ]),
})
export type ExtensionGuideQuery = z.infer<typeof extensionGuideQuery>

export function matchingGuide(query: ExtensionGuideQuery, response: z.infer<typeof extensionGuideResponse>, organizationId: string) {
  if (response.organizationId !== organizationId) return false
  const { result } = response
  if (result.kind === "list") return !query.extensionId
  if (result.source.id !== query.extensionId || (query.digest && result.source.digest !== query.digest)) return false
  return result.kind === "section" ? query.section === result.section.id : !query.section
}

export const extensionCatalog = z.strictObject({
  ...member,
  installations: z.array(extensionPin).max(MAX_EXTENSIONS).refine(items => distinct(items.map(item => item.id))),
})

export const nativeGatewayPinPrefix = "gateway-native:1:"

export async function nativeGatewayEffort(organizationId: string, memberId: string) {
  const pin = nativeGatewayPinPrefix + await sha256(JSON.stringify([organizationId, memberId]))
  const hash = await sha256([organizationId, memberId, pin].join(":"))
  return { pin, variant: "ow_persist_" + hash.slice(0, 24) }
}

const behaviorGateways = z.array(z.strictObject({
  providerID: z.string().regex(/^ipr_[0-9a-z]{26}$/),
  modelID: z.string().max(240).regex(/^gwm_[a-zA-Z0-9_-]+$/),
})).max(512)

export const modelBehaviorCatalog = z.strictObject({
  ...member,
  nativeGateways: behaviorGateways.optional(),
  behaviors: z.array(z.strictObject({
    pin: z.string().regex(/^[a-z][a-z0-9-]{0,63}:[1-9][0-9]{0,9}:[a-f0-9]{64}$/),
    variant: z.string().regex(/^ow_behavior_[a-f0-9]{24}$/),
    plan: modelBehaviorPlan.refine(plan => !plan.persistent),
    gateways: behaviorGateways,
  })).max(32).optional(),
  persistent: z.strictObject({
    gatewayOnly: z.literal(true).optional(),
    scheduled: modelBehaviorPlan.refine(plan => !!plan.persistent).optional(),
    pin: z.string().regex(/^[a-z][a-z0-9-]{0,63}:[1-9][0-9]{0,9}:[a-f0-9]{64}$/),
    variant: z.string().regex(/^ow_persist_[a-f0-9]{24}$/),
    gateways: behaviorGateways,
  }).optional(),
})

export const extensionAudience = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("everyone") }),
  z.strictObject({
    mode: z.literal("members"),
    members: z.array(z.string().regex(/^om_[0-7][0-9a-hjkmnp-tv-z]{25}$/)).max(10_000).refine(distinct),
  }),
])

export function extensionAssigned(raw: unknown, memberId: string) {
  const parsed = extensionAudience.safeParse(raw)
  return parsed.success && (parsed.data.mode === "everyone" || parsed.data.members.includes(memberId))
}

export const extensionSourcePin = extensionPin.extend({
  workspacePermissions: extensionManifest.shape.workspacePermissions,
  media: extensionManifest.shape.media,
  systemPermissions: extensionManifest.shape.systemPermissions,
  servicePermissions: extensionManifest.shape.servicePermissions,
  sessions: extensionManifest.shape.sessions,
  provides: extensionOffers.optional(),
  permissions: extensionManifest.shape.permissions, requiredPermissions: extensionManifest.shape.requiredPermissions,
  audience: extensionAudience,
  audienceRevision: z.int().positive(),
})
export const extensionSourceCatalog = extensionCatalog.extend({
  installations: z.array(extensionSourcePin).max(MAX_EXTENSIONS).refine(items => distinct(items.map(item => item.id))),
})
const tally = z.int().nonnegative()
const impactPin = {
  organizationId: identifier, expectedRevision: z.int().positive(), expectedAudienceRevision: z.int().positive(),
  previousDigest: digest, candidateDigest: digest,
}
export const extensionImpactRequest = z.strictObject({ ...impactPin, workspaceFormats: workspaceFormats.optional() })
export const extensionImpact = z.strictObject({
  ...impactPin, id: slug, binding: z.strictObject({ name: slug, descriptorDigest: digest, tools: z.array(z.string()).max(128) }).nullable(), behaviorPermissions: behaviorPermissions.optional(),
  workspaces: tally, records: z.strictObject({ compatible: tally, incompatible: tally, unchecked: tally }),
  invitations: z.strictObject({ current: tally, ending: tally, expired: tally, ended: tally }),
})
export type ExtensionImpactRequest = z.infer<typeof extensionImpactRequest>

export const extensionAudienceChange = z.strictObject({
  organizationId: identifier, approvedDigest: digest,
  expectedRevision: z.int().positive(), expectedAudienceRevision: z.int().positive(),
  audience: extensionAudience,
})
export const extensionStatus = z.strictObject({
  id: slug,
  status: z.enum(["available", "not_assigned", "permission_required", "service_unavailable", "invalid_release"]),
  version: version.optional(), client: z.boolean().optional(), backend: z.boolean().optional(),
})

export type ExtensionAudience = z.infer<typeof extensionAudience>
export type ExtensionAudienceChange = z.infer<typeof extensionAudienceChange>
export type ExtensionSourcePin = z.infer<typeof extensionSourcePin>
export type ExtensionSourceCatalog = z.infer<typeof extensionSourceCatalog>
export type ExtensionStatus = z.infer<typeof extensionStatus>

export const extensionSnapshot = z.strictObject({ ...member, pin: extensionPin, release: extensionRelease })
const sessionRequestId = z.string().min(1).max(128)
const sessionTitle = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}\u202A-\u202E\u2066-\u2069]+$/u)
const sessionPrompt = z.string().min(1).max(100_000).regex(/^[^\ud800-\udfff\u0000]+$/u).refine(value => value.trim().length > 0)
const sessionDelivery = z.enum(["queue", "steer"])
const nativeSessionId = z.string().regex(/^ses_[a-f0-9]{32}$/)
const channelParticipantId = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)
const channelMessageId = z.string().regex(/^msg_[a-f0-9]{32}$/)
const channelLine = z.string().min(1).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ud800-\udfff]+$/u)
const cleanChannelLine = (max: number) => channelLine.max(max).refine(value => value === value.trim())
const channelAfter = z.int().nonnegative().default(0)
const channelConfirm = z.literal(true).optional()

export const extensionSessionParticipant = z.strictObject({
  id: channelParticipantId,
  ref: digest,
  name: cleanChannelLine(80),
  description: cleanChannelLine(240).optional(),
})
function distinctParticipants(items: readonly z.infer<typeof extensionSessionParticipant>[]) {
  return distinct(items.map(item => item.id)) && distinct(items.map(item => item.ref))
    && distinct(items.map(item => item.name.toLowerCase()))
}
export const extensionSessionChannelOpen = z.strictObject({
  key: cleanChannelLine(128),
  participants: z.array(extensionSessionParticipant).min(2).max(16).refine(distinctParticipants),
})
export const extensionSessionMessage = z.strictObject({
  id: channelMessageId,
  sequence: z.int().positive(),
  from: channelParticipantId,
  to: channelParticipantId,
  text: sessionPrompt.max(8_000),
  at: z.int().nonnegative(),
  inReplyTo: channelMessageId.optional(),
  state: z.enum(["queued", "delivered", "replied", "failed", "stopped"]),
})
export const extensionSessionChannelGrant = z.strictObject({
  memberId: identifier,
  pin: extensionPin.pick({ id: true, revision: true, digest: true }),
})
const channelWire = { id: digest, grant: extensionSessionChannelGrant }
export const extensionSessionChannelWire = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("channelOpen"), ...channelWire, confirm: channelConfirm,
    participants: z.array(extensionSessionParticipant.extend({ sessionId: nativeSessionId })).min(2).max(16)
      .refine(distinctParticipants).refine(items => distinct(items.map(item => item.sessionId))),
  }),
  z.strictObject({ op: z.literal("channelRead"), ...channelWire, after: channelAfter }),
  z.strictObject({ op: z.literal("channelStop"), ...channelWire }),
  z.strictObject({
    op: z.literal("send"), ...channelWire, sessionId: nativeSessionId, messageId: channelMessageId, text: sessionPrompt,
  }),
])

export const extensionSessionCreate = z.strictObject({
  requestId: sessionRequestId,
  title: sessionTitle,
  prompt: sessionPrompt.optional(),
  computerId: z.string().trim().min(1).max(160).optional(),
})
export const extensionSessionFollowUp = z.strictObject({
  requestId: sessionRequestId,
  prompt: sessionPrompt,
  delivery: sessionDelivery.optional(),
  channelId: digest.optional(),
})
export const extensionSessionStatus = z.enum(["idle", "working", "needs_input", "error"])
export const extensionSessionWaitingFor = z.enum(["permission", "question"]).nullable()
export const extensionSessionState = z.strictObject({
  ref: digest,
  title: z.string(),
  status: extensionSessionStatus,
  waitingFor: extensionSessionWaitingFor,
  latestStep: z.string().nullable(),
  finalText: z.string().nullable().optional(),
  computerId: z.string().nullable(),
  version: z.string().min(1).max(64),
  changed: z.boolean().optional(),
  questionCount: z.number().int().positive().nullable().optional(),
  errorCode: z.string().max(64).nullable().optional(),
})
export const extensionSessionComputer = z.strictObject({
  id: z.string().min(1).max(160),
  label: z.string(),
  online: z.boolean(),
  kind: z.enum(["member_machine", "local_sandbox", "cloud_sandbox"]).optional(),
  startsWhenNeeded: z.boolean().optional(),
})
export const extensionSessionAgent = z.strictObject({
  id: z.string().min(1).max(160),
  name: z.string(),
  summary: z.string(),
  paused: z.boolean(),
})
export const extensionSessionAsk = z.strictObject({
  requestId: sessionRequestId,
  message: sessionPrompt,
})
export const extensionSessionRequest = z.discriminatedUnion("op", [
  extensionSessionCreate.extend({ op: z.literal("create"), memberId: identifier }),
  z.strictObject({ op: z.literal("find"), memberId: identifier, requestId: sessionRequestId }),
  z.strictObject({ op: z.literal("open"), memberId: identifier, ref: digest }),
  extensionSessionFollowUp.extend({ op: z.literal("send"), memberId: identifier, ref: digest }),
  z.strictObject({ op: z.literal("stop"), memberId: identifier, ref: digest }),
  z.strictObject({
    op: z.literal("get"), memberId: identifier, ref: digest,
    includeFinalText: z.boolean().optional(),
    afterVersion: z.string().min(1).max(64).optional(),
    waitMs: z.number().int().min(0).max(20_000).optional(),
  }),
  z.strictObject({ op: z.literal("computers"), memberId: identifier }),
  z.strictObject({ op: z.literal("agents"), memberId: identifier }),
  extensionSessionAsk.extend({ op: z.literal("ask"), memberId: identifier, agentId: z.string().trim().min(1).max(160) }),
  extensionSessionChannelOpen.extend({ op: z.literal("channelOpen"), memberId: identifier, confirm: channelConfirm }),
  z.strictObject({ op: z.literal("channelRead"), memberId: identifier, id: digest, after: channelAfter }),
  z.strictObject({ op: z.literal("channelStop"), memberId: identifier, id: digest }),
])
export const extensionSessionResult = z.union([
  z.strictObject({ op: z.literal("create"), ref: digest }),
  z.strictObject({ op: z.literal("find"), ref: digest.nullable() }),
  z.strictObject({ op: z.literal("open"), sessionId: nativeSessionId, title: z.string() }),
  z.strictObject({
    op: z.literal("send"), ref: digest,
    alreadyPresent: z.boolean().optional(),
    queued: z.literal(true).optional(),
    position: z.number().int().positive().optional(),
    steered: z.literal(true).optional(),
  }),
  z.strictObject({ op: z.literal("stop"), ref: digest, stopped: z.boolean() }),
  z.strictObject({ op: z.literal("get"), state: extensionSessionState }),
  z.strictObject({ op: z.literal("get"), unchanged: z.literal(true), version: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("computers"), computers: z.array(extensionSessionComputer) }),
  z.strictObject({ op: z.literal("agents"), agents: z.array(extensionSessionAgent) }),
  z.strictObject({
    op: z.literal("ask"),
    agentId: z.string(),
    agentName: z.string(),
    turnId: z.string(),
    status: z.enum(["succeeded", "running", "failed"]),
    reply: z.string().nullable(),
    error: z.string().nullable(),
  }),
  z.strictObject({
    op: z.literal("channelOpen"), id: digest, stopped: z.boolean(), approved: z.boolean(), titles: z.array(z.string()).max(16),
  }),
  z.strictObject({
    op: z.literal("channelRead"), id: digest, stopped: z.boolean(), more: z.boolean(),
    messages: z.array(extensionSessionMessage).max(40)
      .refine(items => items.every((item, index) => item.sequence > (items[index - 1]?.sequence ?? 0))),
  }),
  z.strictObject({ op: z.literal("channelStop"), stopped: z.boolean() }),
])
export const extensionInvocation = z.strictObject({
  action, input: jsonObject, request: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,95}$/),
})
const endpoint = {
  provider: extensionPin.pick({ id: true, revision: true, digest: true }),
  memberId: identifier,
}
export const serviceInvocation = z.strictObject({
  ...endpoint, name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/), ...extensionInvocation.omit({ action: true }).shape,
})
export const CHANNEL_FRAME_TYPE = "application/vnd.openwork.frames"
export const CHANNEL_FRAME_LIMIT = 1_048_576
export const channelRequest = z.strictObject({
  ...endpoint, channel: slug, mode: z.enum(["watch", "control"]),
  operation: z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("open") }),
    z.strictObject({ op: z.literal("next"), id: z.uuidv4() }),
    z.strictObject({ op: z.literal("send"), id: z.uuidv4(), sequence: z.int().positive(), input: jsonObject }),
    z.strictObject({ op: z.literal("close"), id: z.uuidv4() }),
  ]),
})
export type ServiceInvocation = z.infer<typeof serviceInvocation>
export type ChannelRequest = z.infer<typeof channelRequest>

export const extensionChange = z.strictObject({
  organizationId: identifier, id: slug, expectedRevision: z.int().nonnegative(),
  expectedAudienceRevision: z.int().positive().optional(),
  approvedDigest: digest, release: extensionRelease.nullable(), audience: extensionAudience.optional(),
}).refine(change => change.release ? change.release.id === change.id : change.expectedRevision > 0,
  "Supply the matching release and revision.")
  .refine(change => change.expectedRevision === 0 ? !!change.audience : !change.audience,
    "Specify an audience for a new installation. Edit an existing audience separately.")
  .refine(change => (change.release !== null && change.expectedRevision > 0) === (change.expectedAudienceRevision !== undefined),
    "Supply the current audience revision when updating an installed release.")

export type ExtensionManifest = z.infer<typeof extensionManifest>
export type ExtensionRelease = z.infer<typeof extensionRelease>
export type ExtensionPin = z.infer<typeof extensionPin>
export type ExtensionCatalog = z.infer<typeof extensionCatalog>
export type ExtensionSnapshot = z.infer<typeof extensionSnapshot>
export type ExtensionSessionStatus = z.infer<typeof extensionSessionStatus>
export type ExtensionSessionWaitingFor = z.infer<typeof extensionSessionWaitingFor>
export type ExtensionSessionState = z.infer<typeof extensionSessionState>
export type ExtensionSessionComputer = z.infer<typeof extensionSessionComputer>
export type ExtensionSessionAgent = z.infer<typeof extensionSessionAgent>
export type ExtensionSessionAsk = z.infer<typeof extensionSessionAsk>
export type ExtensionSessionParticipant = z.infer<typeof extensionSessionParticipant>
export type ExtensionSessionMessage = z.infer<typeof extensionSessionMessage>
export type ExtensionSessionChannelGrant = z.infer<typeof extensionSessionChannelGrant>
export type ExtensionSessionChannelWire = z.input<typeof extensionSessionChannelWire>
export type ExtensionSessionChannels = {
  open(input: z.infer<typeof extensionSessionChannelOpen>): Promise<{ id: string; stopped: boolean }>
  read(id: string, options?: { after?: number; signal?: AbortSignal }): Promise<{
    id: string; stopped: boolean; messages: ExtensionSessionMessage[]; more: boolean
  }>
  stop(id: string): Promise<{ stopped: boolean }>
}
export type ExtensionSessionRequest = z.infer<typeof extensionSessionRequest>
export type ExtensionSessionResult = z.infer<typeof extensionSessionResult>
export type ExtensionInvocation = z.infer<typeof extensionInvocation>
export type ExtensionChange = z.infer<typeof extensionChange>

const encoder = new TextEncoder()

export async function sha256(text: string) {
  const hash = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(text))
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("")
}

export function extensionDigest(release: ExtensionRelease) {
  return sha256(JSON.stringify(release, (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value))
}

export async function verifyExtensionRelease(raw: unknown, expectedDigest?: string) {
  const release = extensionRelease.parse(raw)
  if (encoder.encode(JSON.stringify(release)).byteLength > MAX_EXTENSION_BYTES) {
    throw new Error("The extension release exceeds 1 MiB.")
  }
  if (release.client && (encoder.encode(release.client.code).byteLength > MAX_EXTENSION_CODE_BYTES ||
      await sha256(release.client.code) !== release.client.sha256)) {
    throw new Error("The extension bundle differs from the reviewed bytes.")
  }
  const guest = release.client?.guest
  if (guest && (encoder.encode(guest.code).byteLength > MAX_EXTENSION_CODE_BYTES || await sha256(guest.code) !== guest.sha256)) {
    throw new Error("The guest entry differs from the reviewed bytes.")
  }
  if (expectedDigest !== undefined && await extensionDigest(release) !== expectedDigest) {
    throw new Error("The extension release differs from the approved digest.")
  }
  return release
}
