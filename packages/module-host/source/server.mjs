import { check, operation, parse } from "../protocol.mjs"
import { readRelease } from "./release.mjs"

export async function installService(host, folder, digest, id, contracts) {
  const release = readRelease(folder, digest)
  const code = Buffer.from(release.server).toString("base64")
  const { default: sources } = await import("data:text/javascript;base64," + code)
  const source = sources.find(item => item.id === id)
  check(source && Object.keys(source.handlers).every(key => Object.hasOwn(contracts, key)), "unknown_service")
  const operations = Object.entries(contracts).map(([method, contract]) => {
    const handler = source.handlers[method]
    check(typeof handler === "function", "missing_method")
    check(source.permissions.every(action => contract.permitted.includes(action)), "unapproved_dependency")
    return operation(id + "." + method + "@" + contract.version, contract.title, contract.input,
      async ({ call }, input) => parse(contract.output, await handler(Object.freeze({ call }), input)), {
        effect: "provider", visibility: contract.visibility ?? "internal", dependencies: source.permissions,
        cache: false, authorize: ctx => ctx.identity.org === release.review.organizationId &&
          source.permissions.every(action => ctx.can(action)) && contract.authorize(ctx),
      })
  })
  return host.register({ id, operations })
}
