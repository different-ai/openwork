import { readFile } from "node:fs/promises"
import { isDeepStrictEqual } from "node:util"
import { z } from "zod"
import { parseModelsDevCatalogProviders } from "../src/llm/models-dev.js"
import { createTrueFoundryClient, planTrueFoundryCatalog } from "../src/llm/truefoundry.js"
import { hasTrueFoundryUpfrontPrice } from "../src/llm/truefoundry-models.js"

const snapshot = z.object({
  capturedAt: z.iso.datetime(),
  previous: z.array(z.object({ id: z.string().min(1), name: z.string(), config: z.record(z.string(), z.unknown()) })).min(1).max(500),
  inventory: z.array(z.record(z.string(), z.unknown())).min(1).max(500),
  integrations: z.union([z.array(z.unknown()), z.literal("denied"), z.literal("timeout")]),
  catalog: z.record(z.string(), z.unknown()).nullable(),
}).strict()

async function preflight(path: string | undefined) {
  if (!path) throw new Error("snapshot required")
  const input = snapshot.parse(JSON.parse(await readFile(path, "utf8")))
  const now = Date.now()
  const age = now - Date.parse(input.capturedAt)
  if (age < 0 || age >= 15 * 60_000) throw new Error("snapshot expired")
  // The fetch implementation is closed over the input and has no network path.
  const controlPlaneUrl = "https://control.example.test"
  const gatewayBaseUrl = "https://gateway.example.test"
  const client = createTrueFoundryClient({ controlPlaneUrl, gatewayBaseUrl }, async (resource, init) => {
    if (init?.method !== "GET") throw new Error("unexpected preflight write")
    const url = new URL(String(resource))
    if (url.pathname === "/api/svc/v1/users") return Response.json({ data: [{ id: "fixture-user", email: "fixture@example.test", active: true }] })
    if (url.pathname === "/api/svc/v1/personal-access-tokens/for-user") return Response.json({ data: [], pagination: { total: 0 } })
    if (url.pathname === "/models") return Response.json({ data: input.inventory })
    if (url.pathname === "/api/svc/v1/provider-integrations") {
      if (input.integrations === "timeout") throw new DOMException("fixture timeout", "TimeoutError")
      if (input.integrations === "denied") return new Response(null, { status: 403 })
      return Response.json({ data: input.integrations })
    }
    throw new Error("unexpected preflight read")
  })
  const load = async () => {
    if (input.catalog === null) throw new Error("catalog unavailable")
    return parseModelsDevCatalogProviders(input.catalog)
  }
  const { catalog, discoveryWarning } = await planTrueFoundryCatalog(client, "preflight", load, input.previous, () => now)
  const planned = new Map(catalog.map((entry) => [entry.id, entry]))
  const originallyPriced = input.previous.filter(hasTrueFoundryUpfrontPrice)
  const lost = originallyPriced.filter((row) => {
    const next = planned.get(row.id)
    return !next || !hasTrueFoundryUpfrontPrice(next)
  }).length
  const rates = ({ config }: { config: Record<string, unknown> }) => {
    const { cost, privatePricing, pricingTargets } = config
    return { cost, privatePricing, pricingTargets: Array.isArray(pricingTargets) ? pricingTargets.map((target: unknown) => {
      const parsed = z.object({ target: z.string(), cost: z.unknown().optional(), privatePricing: z.unknown().optional() }).safeParse(target)
      return parsed.success ? parsed.data : null
    }) : undefined }
  }
  const changed = originallyPriced.filter((row) => {
    const next = planned.get(row.id)
    return next && hasTrueFoundryUpfrontPrice(next) && !isDeepStrictEqual(rates(row), rates(next))
  }).length
  const unpriced = catalog.filter((entry) => !hasTrueFoundryUpfrontPrice(entry)).length
  const hold = lost > 0 || changed > 0 || unpriced > 0 || discoveryWarning !== null
  console.log(JSON.stringify({ decision: hold ? "hold" : "review", planned: catalog.length, originallyPriced: originallyPriced.length,
    lost, changed, unpriced, discoveryWarning: discoveryWarning !== null }))
  if (hold) process.exitCode = 2
}

await preflight(process.argv[2]).catch(() => {
  console.error("TrueFoundry preflight could not read or verify the snapshot. Hold rollout.")
  process.exitCode = 2
})
