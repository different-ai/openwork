import { z } from "zod"
import { check, operation, parse } from "../protocol.mjs"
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

export async function installFunctions(host, folder, digest, id, {
  permissions = [], tools = [], authorize = () => true, localAccount, beforeCommit,
} = {}) {
  const release = readRelease(folder, digest)
  const installedFor = audienceFor(release, localAccount)
  const spec = release.review.services.find(item => item.id === id)
  check(spec?.functions?.length, "unknown_service")
  check(Array.isArray(permissions) && spec.permissions.every(key => resourcePermissions.includes(key) && permissions.includes(key)),
    "unapproved_resource")
  check(Array.isArray(tools) && tools.every(name => spec.functions.some(fn => fn.tool && fn.name === name)), "unapproved_tool")
  const source = await activate(release, id)
  const requires = dependencies(spec.permissions)
  const operations = spec.functions.map(fn => {
    const handler = source.handlers[fn.name]
    check(Object.hasOwn(source.handlers, fn.name) && typeof handler === "function", "missing_method")
    const { input, output } = schemas(fn)
    const tool = fn.tool && tools.includes(fn.name)
    const audience = identity => installedFor(identity) &&
      (identity.kind === "person" || (tool && identity.kind === "agent"))
    const op = operation(fn.action, fn.title, input, async (ctx, values) => {
      const args = fn.parameters.map(field => Object.hasOwn(values, field.name) ? values[field.name] : undefined)
      const value = await source.run(resources(ctx, spec.permissions), () => handler(...args))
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
      discover: audience,
      description: { ...op.description, source: id, export: fn.name, tool, output: z.toJSONSchema(output, { io: "output" }) },
    }
  })
  const uninstall = host.register({ id: "rpc-" + id, operations })
  return { actions: spec.functions.map(fn => fn.action), dependencies: requires, uninstall }
}
