import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs"
import { isAbsolute } from "node:path"
import {
  actionFor, describeBackend, remoteBackend, reviewDescriptor, reviewInstallation, validated, type Call, type Descriptor, type WorkspaceView,
} from "@openwork/module-host/backend"
import {
  extensionManifest, isLocalBackend, sha256, verifyExtensionRelease, type ExtensionInvocation, type ExtensionManifest,
  type ExtensionPin, type ExtensionRelease,
} from "@openwork/types/extensions"
import { z } from "zod"
import { computerControlJson, computerFunctions, isComputerBinding, type ComputerCall } from "../computers/service-protocol.js"

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:-]{0,95}$/)
const origin = z.string().max(2048).refine(value =>
  value.startsWith("https://") || /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/.test(value))
const workspacePolicy = z.strictObject({
  name: identifier,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  collection: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  actions: z.array(z.enum(["read", "create", "update"])).min(1).max(3),
  write: z.boolean().default(false),
}).refine(rule => new Set(rule.actions).size === rule.actions.length &&
  (!rule.actions.includes("update") || rule.actions.includes("read")))
export type WorkspacePolicy = z.infer<typeof workspacePolicy>
const bindings = z.array(z.strictObject({
  organizationId: identifier,
  extensionId: extensionManifest.shape.id,
  binding: extensionManifest.shape.id,
  origin,
  token: z.string().min(1).max(4096),
  descriptorDigest: z.string().regex(/^[a-f0-9]{64}$/),
  functions: z.array(z.string().min(1).max(64)).min(1).max(128),
  reads: z.array(z.string().min(1).max(64)).max(128).default([]),
  permissions: extensionManifest.shape.permissions,
  requiredPermissions: extensionManifest.shape.requiredPermissions,
  workspaces: z.array(workspacePolicy).max(128).default([]),
  publication: z.strictObject({
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    consumers: z.array(z.strictObject({
      id: extensionManifest.shape.id, digest: z.string().regex(/^[a-f0-9]{64}$/),
      permissions: extensionManifest.shape.servicePermissions.unwrap(),
    })).max(32).default([]),
    machines: z.array(extensionManifest.shape.id).max(8).default([]),
  }).optional(),
})).max(2048)

type Invocation = {
  release: ExtensionRelease
  pin: ExtensionPin
  actor: { organizationId: string, userId: string, memberId: string }
  call: ExtensionInvocation
  signal: AbortSignal
  recheck: () => Promise<boolean>
  reserve: () => Promise<void>
  openWorkspace?: (id: string, policy: WorkspacePolicy, signal: AbortSignal) => Promise<{
    snapshot: WorkspaceView; commit: (mutation: unknown) => Promise<void>
  }>
}

function deny(): never {
  throw new Error("Extension service unavailable.")
}

export class InvalidExtensionInput extends Error {}

function checkedInput(schema: Parameters<typeof validated>[0], input: ExtensionInvocation["input"]): Call["input"] {
  try {
    const data = validated(schema, input)
    if (data !== null && typeof data === "object" && !Array.isArray(data)) return data
  } catch {
    throw new InvalidExtensionInput("Invalid extension input.")
  }
  throw new InvalidExtensionInput("Invalid extension input.")
}

function operatorPolicy(file: string | undefined) {
  let cached: { source: string, data: z.infer<typeof bindings> } | undefined
  function load() {
    if (!file || !isAbsolute(file)) return deny()
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > 1_048_576) return deny()
      const bytes = readFileSync(fd)
      if (bytes.byteLength !== stat.size) return deny()
      const source = bytes.toString("utf8")
      if (cached?.source !== source) cached = { source, data: bindings.parse(JSON.parse(source)) }
      return cached.data
    } finally {
      closeSync(fd)
    }
  }
  function read() {
    try {
      return load()
    } catch {
      cached = undefined
      return deny()
    }
  }
  return (release: ExtensionManifest, organizationId: string) => {
    const matches = read().filter(entry => entry.organizationId === organizationId &&
      entry.extensionId === release.id && entry.binding === release.backend?.binding)
    const selected = matches[0]
    if (matches.length !== 1 || !selected) return deny()
    return selected
  }
}

function authorize(configured: ReturnType<typeof operatorPolicy>, release: ExtensionManifest, organizationId: string) {
  const selected = configured(release, organizationId)
  const review = reviewInstallation(release.backend?.descriptor, {
    organizationId, installationId: release.id, backend: selected.binding,
    resources: Object.fromEntries(selected.permissions.map(key => [key, selected.binding])),
    reads: selected.reads,
  })
  const names = new Set(selected.functions)
  const exposed = review.descriptor.functions.filter(fn => names.has(fn.name))
  const required = Object.keys(review.policy.resources)
  if (new Set(selected.workspaces.map(rule => rule.name)).size !== selected.workspaces.length) deny()
  for (const rule of selected.workspaces) {
    const fn = exposed.find(item => item.name === rule.name)
    if (!fn || fn.tool || !release.workspacePermissions?.includes("workspace.read") ||
      (rule.actions.some(action => action !== "read") && !release.workspacePermissions.includes("workspace.write")) ||
      (rule.write && selected.reads.includes(rule.name)) || release.backend?.provides?.functions?.includes(rule.name)) deny()
  }
  if (review.descriptor.id !== release.id || selected.descriptorDigest !== review.descriptorDigest ||
    names.size !== selected.functions.length || exposed.length !== names.size ||
    selected.reads.some(key => !names.has(key)) ||
    release.permissions.length !== required.length || !release.permissions.every(key => required.includes(key)) ||
    !selected.requiredPermissions.every(key => release.requiredPermissions.includes(key))) return deny()
  const service = remoteBackend({ origin: selected.origin, token: selected.token, timeoutMs: 20_000 })
  return { selected, service, review, exposed }
}

async function matchService(auth: ReturnType<typeof authorize>, signal: AbortSignal) {
  const current = await describeBackend(auth.service, { signal })
  if (auth.review.descriptorDigest !== current.digest) deny()
}

function backendCall(actor: Invocation["actor"], descriptor: Descriptor, fn: Descriptor["functions"][number], call: ExtensionInvocation): Call {
  const memberId = identifier.parse(actor.memberId)
  return {
    protocol: descriptor.protocol, id: descriptor.id, revision: descriptor.revision,
    name: fn.name, input: checkedInput(fn.input, call.input), requestId: identifier.parse(call.request), permissions: fn.permissions,
    actor: {
      organizationId: identifier.parse(actor.organizationId), installationId: descriptor.id,
      memberId, actorId: memberId, kind: "person",
    },
  }
}

async function invokeComputer(options: Invocation, release: ExtensionRelease) {
  const { actor, pin, call, openWorkspace, recheck } = options
  const { backend } = release
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(15_000)])
  signal.throwIfAborted()
  if (!backend || !release.client || !pin.client || !openWorkspace) return deny()
  const grant = computerFunctions(release).find(fn => fn.action === call.action)
  const { descriptor } = reviewDescriptor(backend.descriptor)
  const fn = descriptor.functions.find(fn => fn.name === grant?.name)
  if (!grant || !fn) return deny()
  const request = backendCall(actor, descriptor, fn, call)
  const id = z.uuidv4().safeParse(request.input.workspaceId)
  if (!id.success) throw new InvalidExtensionInput("Invalid extension input.")
  const { serviceMemberEnabled } = await import("../computers/service-host.js")
  async function current() {
    signal.throwIfAborted()
    if (!await serviceMemberEnabled(actor) || await recheck() !== true) deny()
    signal.throwIfAborted()
  }
  const policy: WorkspacePolicy = { name: fn.name, digest: pin.digest, collection: grant.collection, actions: ["create"], write: false }
  await current()
  const room = await openWorkspace(id.data, policy, signal)
  const workspace: WorkspaceView = {
    id: room.snapshot.id, installationRevision: room.snapshot.installationRevision, collection: grant.collection,
    permissions: ["create"], write: false, rows: [],
  }
  const job: ComputerCall = { ...request, workspace }
  if (!computerControlJson.safeParse(job).success) throw new InvalidExtensionInput("Invalid extension input.")
  const { serviceMailbox } = await import("../computers/service-mailbox.js")
  await current()
  const result = await serviceMailbox.request({ organizationId: actor.organizationId, extensionId: release.id, digest: pin.digest }, job, signal)
  await current()
  if (!computerControlJson.safeParse(result).success) return deny()
  const checked = validated(fn.output, result, true)
  await room.commit(undefined)
  await current()
  return checked
}

function localBackendActions(release: ExtensionManifest) {
  if (!isLocalBackend(release.backend) || release.backend.binding !== "local" || release.permissions.length) return deny()
  const review = reviewDescriptor(release.backend.descriptor)
  if (review.descriptor.id !== release.id || review.permissions.length) return deny()
  const functions = review.descriptor.functions
  if (release.backend.provides?.functions?.some(name => !functions.some(fn => fn.name === name))) return deny()
  if (release.backend.local.agentTools?.some(name => !functions.some(fn => fn.name === name && fn.tool === true))) return deny()
  return [...review.actions]
}

export function extensionServices(file: string | undefined) {
  const configured = operatorPolicy(file)

  function backendActions(release: ExtensionManifest, organizationId: string) {
    if (!release.backend) return []
    if (isLocalBackend(release.backend)) return localBackendActions(release)
    if (isComputerBinding(release.backend.binding)) return computerFunctions(release).map(fn => fn.action)
    const { exposed } = authorize(configured, release, organizationId)
    return exposed.map(fn => actionFor(release.id, fn.name))
  }

  async function validateBackend(release: ExtensionRelease, organizationId: string, signal?: AbortSignal) {
    if (!release.backend) return
    if (isLocalBackend(release.backend)) {
      signal?.throwIfAborted()
      localBackendActions(release)
      if (await sha256(release.backend.local.code) !== release.backend.local.sha256) return deny()
      signal?.throwIfAborted()
      return
    }
    if (isComputerBinding(release.backend.binding)) {
      signal?.throwIfAborted()
      if (!release.client) return deny()
      computerFunctions(release)
      return
    }
    const auth = authorize(configured, release, organizationId)
    const deadline = AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])])
    await matchService(auth, deadline)
    const live = configured(release, organizationId)
    if (JSON.stringify(live) !== JSON.stringify(auth.selected)) deny()
    deadline.throwIfAborted()
  }

  async function invokeBackend(options: Invocation) {
    const { actor, call, pin, recheck } = options
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30_000)])
    const release = await verifyExtensionRelease(options.release, pin.digest)
    if (pin.id !== release.id || pin.version !== release.version || !pin.actions.includes(call.action)) return deny()
    if (isLocalBackend(release.backend)) return deny()
    if (isComputerBinding(release.backend?.binding)) return invokeComputer(options, release)
    const auth = authorize(configured, release, actor.organizationId)
    const { descriptor } = auth.review
    const fn = auth.exposed.find(fn => actionFor(release.id, fn.name) === call.action)
    if (!fn) return deny()
    const request = backendCall(actor, descriptor, fn, call)
    async function current() {
      signal.throwIfAborted()
      if (await recheck() !== true) deny()
      const live = configured(release, actor.organizationId)
      if (JSON.stringify(live) !== JSON.stringify(auth.selected)) deny()
      signal.throwIfAborted()
    }
    await current()
    await matchService(auth, signal)
    await current()
    if (!auth.selected.reads.includes(fn.name)) {
      await options.reserve()
      await current()
    }
    const policy = auth.selected.workspaces.find(rule => rule.name === fn.name)
    async function open(rule: WorkspacePolicy) {
      const id = z.uuidv4().safeParse(request.input.workspaceId)
      if (!options.openWorkspace || rule.digest !== pin.digest || !id.success) return deny()
      return options.openWorkspace(id.data, rule, signal)
    }
    const room = policy ? await open(policy) : undefined
    if (room) await current()
    const { result, mutation } = room
      ? await auth.service.invokeWorkspace(request, room.snapshot, { signal })
      : { result: await auth.service.invoke(request, { signal }), mutation: undefined }
    await current()
    const checked = validated(fn.output, result, true)
    if (JSON.stringify([checked, mutation]).includes(auth.selected.token)) deny()
    if (mutation !== undefined && !policy?.write) deny()
    if (room) {
      await room.commit(mutation)
      await current()
    }
    return checked
  }

  function providerBinding(release: ExtensionManifest, organizationId: string, digest: string,
    access: { machine: string } | { id: string; digest: string; permissions: string[] }) {
    if (isLocalBackend(release.backend) || isComputerBinding(release.backend?.binding)) return deny()
    const auth = authorize(configured, release, organizationId)
    const publication = auth.selected.publication
    if (!publication || publication.digest !== digest || !release.backend?.provides) return deny()
    if ("machine" in access) {
      if (!publication.machines.includes(access.machine)) return deny()
    } else {
      const consumers = publication.consumers.filter(item => item.id === access.id && item.digest === access.digest)
      if (consumers.length !== 1 || !access.permissions.length ||
        !access.permissions.every(key => consumers[0]?.permissions.includes(key))) return deny()
    }
    return {
      service: auth.service,
      verify: (signal: AbortSignal) => matchService(auth, signal),
      current: () => JSON.stringify(configured(release, organizationId)) === JSON.stringify(auth.selected),
      safe: (data: unknown) => !(data instanceof Uint8Array
        ? Buffer.from(data).includes(auth.selected.token) : JSON.stringify(data).includes(auth.selected.token)),
    }
  }

  return { backendActions, validateBackend, invokeBackend, providerBinding }
}
