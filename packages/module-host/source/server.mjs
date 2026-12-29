import { z } from "zod"
import { check, fingerprint, id as identifier, operation, parse } from "../protocol.mjs"
import { dependencies, resources, resourcePermissions } from "./resources.mjs"
import { schemas } from "./wire.mjs"
import { readRelease } from "./release.mjs"

async function activate(release, id) {
  const code = Buffer.from(release.server).toString("base64")
  const { default: sources } = await import("data:text/javascript;base64," + code)
  const source = sources.find(item => item.id === id)
  check(source, "unknown_service")
  if (!source.load) return source
  const entry = await source.load()
  return { ...source, handlers: source.functions ? entry : entry.default }
}

// A local release can be installed into an isolated development host under
// exactly one verified member. A published organization cannot be rebound.
function audienceFor(release, preview) {
  const org = release.review.organizationId
  if (!preview) return identity => identity.org === org
  check(org === "local" && preview.organizationId && preview.userId && preview.installation, "invalid_local_account")
  const { organizationId, userId, installation } = preview
  return identity => identity.org === organizationId && identity.app === installation && identity.kind === "person" &&
    identity.member === userId && identity.actor === userId
}

export async function installService(host, folder, digest, id, contracts, { localAccount } = {}) {
  const release = readRelease(folder, digest)
  const audience = audienceFor(release, localAccount)
  const approved = release.review.services.find(item => item.id === id)
  check(approved && !approved.functions, "unknown_service")
  for (const contract of Object.values(contracts)) {
    check(approved.permissions.every(action => contract.permitted.includes(action)), "unapproved_dependency")
  }
  const source = await activate(release, id)
  check(source.handlers && typeof source.handlers === "object" && !Array.isArray(source.handlers), "unknown_service")
  check(Object.keys(source.handlers).every(key => Object.hasOwn(contracts, key)), "unknown_service")
  const operations = Object.entries(contracts).map(([method, contract]) => {
    const handler = source.handlers[method]
    check(typeof handler === "function", "missing_method")
    return operation(id + "." + method + "@" + contract.version, contract.title, contract.input,
      async ({ call }, input) => parse(contract.output, await handler(Object.freeze({ call }), input)), {
        effect: "provider", visibility: contract.visibility ?? "internal", dependencies: source.permissions,
        cache: false, authorize: ctx => audience(ctx.identity) &&
          source.permissions.every(action => ctx.can(action)) && contract.authorize(ctx),
      })
  })
  return host.register({ id, operations })
}

const memberRead = z.strictObject({
  organizationId: identifier, installation: identifier, userId: identifier, actorId: identifier,
  permissions: z.array(z.enum(["identity.read", "storage.read", "blobs.read"])).max(3),
})

function readGrant(delegate, approved, installedFor) {
  if (delegate === undefined) return
  const result = memberRead.safeParse(delegate)
  check(result.success, "invalid_delegation")
  const { organizationId: org, installation: app, userId: member, actorId: actor, permissions } = result.data
  check(actor !== member && installedFor({ org, app, member, actor: member, kind: "person" }), "invalid_delegation")
  check(permissions.every(key => approved.includes(key)), "unapproved_resource")
  return { org, app, member, actor, permissions: [...new Set(permissions)].sort() }
}

export async function installFunctions(host, folder, digest, id, {
  permissions = [], tools = [], authorize = () => true, localAccount, beforeCommit, delegate,
} = {}) {
  const release = readRelease(folder, digest)
  const installedFor = audienceFor(release, localAccount)
  const spec = release.review.services.find(item => item.id === id)
  check(spec?.functions?.length, "unknown_service")
  check(Array.isArray(permissions) && spec.permissions.every(key => resourcePermissions.includes(key) && permissions.includes(key)),
    "unapproved_resource")
  check(Array.isArray(tools) && tools.every(name => spec.functions.some(fn => fn.tool && fn.name === name)), "unapproved_tool")
  const selected = new Set(tools)
  const grant = readGrant(delegate, spec.permissions, installedFor)
  const delegatedRevision = grant && fingerprint(["member-read:1", digest, grant])
  const source = await activate(release, id)
  const reader = grant && selected.size ? await activate(release, id) : undefined
  const requires = dependencies(spec.permissions)
  const operations = spec.functions.map(fn => {
    const handler = source.handlers[fn.name]
    check(Object.hasOwn(source.handlers, fn.name) && typeof handler === "function", "missing_method")
    const { input, output } = schemas(fn)
    const tool = fn.tool && selected.has(fn.name)
    const read = tool && reader?.handlers[fn.name]
    if (tool && reader) check(Object.hasOwn(reader.handlers, fn.name) && typeof read === "function", "missing_method")
    const audience = identity => {
      if (identity.kind === "person") return installedFor(identity)
      if (identity.kind !== "agent" || !tool) return false
      if (!grant) return installedFor(identity)
      return identity.org === grant.org && identity.app === grant.app &&
        identity.member === grant.member && identity.actor === grant.actor
    }
    const op = operation(fn.action, fn.title, input, async (ctx, values) => {
      const args = fn.parameters.map(field => Object.hasOwn(values, field.name) ? values[field.name] : undefined)
      const delegated = ctx.identity.kind === "agent" ? grant : undefined
      const invoke = delegated ? read : handler
      const value = await source.run(resources(ctx, spec.permissions, delegated), () => invoke(...args))
      // Revalidate a remote principal here, while resource writes are still
      // staged. The host independently checks its local grant at commit.
      if (beforeCommit) await beforeCommit(ctx.signal)
      if (fn.result.kind === "void") {
        check(value === undefined, "invalid_result", "The server returned an unexpected value.", 500)
        return null
      }
      const parsed = output.safeParse(value)
      check(parsed.success, "invalid_result", "The server result did not match its signature.", 500)
      return parsed.data
    }, {
      visibility: "external", effect: "provider", requiresRequest: true, dependencies: requires,
      authorize: (ctx, values) => audience(ctx.identity) &&
        authorize({ identity: ctx.identity, action: fn.action, name: fn.name }, values) === true,
    })
    return {
      ...op, revision: digest,
      receiptRevision: identity => identity.kind === "agent" && grant ? delegatedRevision : digest,
      discover: (identity, _allowed, memberActions) => audience(identity) &&
        (!grant || identity.kind === "person" || memberActions.includes(fn.action)),
      description: { ...op.description, source: id, export: fn.name, tool, ...(tool && fn.description && { toolDescription: fn.description }), output: z.toJSONSchema(output, { io: "output" }) },
    }
  })
  const uninstall = host.register({ id: "rpc-" + id, operations })
  return { actions: spec.functions.map(fn => fn.action), dependencies: requires, uninstall }
}
