import { createHost, connect, listen, fingerprint } from "../../../../packages/module-host/index.mjs"
import { pack, fields, provide, check, publicNames } from "../contracts.mjs"
import { dispatch, output, profile } from "./profile.mjs"

// A separate provider. This deployment charges a flat rate per completed version.
// Admission and the invoice use the same contract, even if the caller disconnects.
export async function serveFarm(worker, { filename, provider = "workshop", firm = true, cents = 240 } = {}) {
  const host = createHost({ filename })
  const offer = profile.parse({ contract: "vessel.render@1", provider, firm, cents })
  const active = new Map()
  async function render(ctx, request) {
    const { operation, source, ceiling } = request
    check(offer.firm && offer.cents <= ceiling, "over_budget", "This renderer cannot guarantee your spending limit.")
    check(fingerprint(source.model) === source.digest, "asset_changed")
    const spec = fingerprint(request)
    const prior = ctx.atomic(tx => {
      const job = tx.get("jobs", operation)
      if (job) {
        check(job.value.spec === spec, "operation_changed")
        return job.value.receipt
      }
      tx.put("jobs", operation, 0, { spec })
    })
    if (prior) return prior
    if (!active.has(operation)) {
      const rendering = worker.send({ action: "render", ...source.model }).then(({ png }) =>
        output.parse({ provider, digest: source.digest, operation, cents: offer.cents, png }))
      active.set(operation, rendering.finally(() => active.delete(operation)))
    }
    const result = await active.get(operation)
    return ctx.atomic(tx => {
      const job = tx.get("jobs", operation)
      if (job.value.receipt) return job.value.receipt
      tx.put("jobs", operation, job.revision, { spec, receipt: result }, { cents: result.cents, operation })
      return result
    })
  }
  const farm = pack("farm", {
    profile: fields("Fixed price for one staged design", {}, () => offer),
    render: provide("Render a staged ceramic design", dispatch.shape, render, { cache: false }),
  })
  host.register(farm)
  const allowed = publicNames([farm])
  const org = "tenant", actor = "studio", app = "remote"
  host.configure(org, { permitted: allowed })
  host.account(org, actor, { kind: "person", member: actor, allowed })
  host.install(org, app, { allowed })
  const server = await listen(host)
  const secret = host.issue({ org, actor, app, actions: allowed, ttl: 86_400_000 })
  const client = connect(server.origin, secret)
  return {
    client, origin: server.origin,
    async close() { client.close(); await server.close(); host.revoke(secret); host.close() },
  }
}

export function bindFarm(host, org, client, expectedProvider) {
  // Provider address and credentials are supplied outside the extension by its operator.
  return host.bind(org, "studio", "render", async payload => {
    const request = dispatch.parse(payload)
    const offer = profile.parse(await client.call("farm.profile@1"))
    check(offer.provider === expectedProvider, "wrong_farm")
    check(offer.firm && offer.cents <= request.ceiling, "over_budget", "No renderer can guarantee this cap.")
    const result = output.parse(await client.call("farm.render@1", request, { request: request.operation }))
    check(result.operation === request.operation && result.cents === offer.cents &&
      result.digest === request.source.digest && result.provider === offer.provider, "wrong_asset")
    return result
  })
}
