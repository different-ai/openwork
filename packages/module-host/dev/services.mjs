import { check, createHost, fingerprint, listen, operation, z } from "../index.mjs"
import { readRelease } from "../source/release.mjs"
import { installFunctions, installService } from "../source/server.mjs"
import { resourcePermissions } from "../source/resources.mjs"

const transcribe = "dictation.transcribe@1"
const contracts = {
  transcribe: {
    title: "Transcribe a short recording locally", version: 1, visibility: "external",
    input: z.strictObject({ clip: z.string().min(32).max(900_000).base64() }),
    output: z.strictObject({ text: z.string().trim().min(1).max(16_384), operation: z.string().regex(/^[a-f0-9]{64}$/) }),
    permitted: ["gateway.voice@1"], authorize: ctx => ctx.identity.kind === "person",
  },
}

function model(mode, input) {
  return operation("gateway." + mode + "@1", "Use the local operator's " + mode + " binding",
    z.strictObject(input), async (ctx, payload) => {
      const operation = fingerprint([ctx.identity, ctx.action, ctx.request])
      const result = await ctx.invoke(mode, payload)
      check(typeof result === "string" && result.length > 0 && result.length <= 32_768, "invalid_result")
      // The real Gateway meters the member. The local relay adds no charge.
      return { operation, result, cents: 0 }
    }, { effect: "provider", visibility: "internal", authorize: ctx => ctx.identity.kind === "person" })
}

// No profile or Gateway credential enters this installation. The caller runs
// this module in a fresh worker per reviewed release and provides narrow ports.
export async function serveModules({ directory, digest, database, localAccount, speech, inference }, remote) {
  const { review } = readRelease(directory, digest)
  check(review.organizationId === "local", "invalid_release")
  const { organizationId: org, userId: actor, installation: app } = localAccount
  const host = createHost({ filename: database })
  const cleanup = new AsyncDisposableStack()
  cleanup.defer(host.close)
  try {
    const services = Object.fromEntries(review.clients.map(client => [client.id, []]))
    const permissions = resourcePermissions.filter(name => inference || name !== "models.generate")
    const actions = new Set()
    const operations = []
    let provider = null
    if (inference) {
      operations.push(model("chat", { text: z.string().min(1).max(16_384) }))
      cleanup.defer(host.bind(org, "gateway", "chat", ({ text }, { signal }) => remote("generate", text, signal)))
    }
    for (const source of review.services) {
      if (source.functions) {
        const typed = await installFunctions(host, directory, digest, source.id, {
          localAccount, permissions, beforeCommit: signal => remote("confirm", null, signal),
        })
        cleanup.defer(typed.uninstall)
        if (Object.hasOwn(services, source.id)) {
          services[source.id] = typed.actions
          for (const action of [...typed.actions, ...typed.dependencies]) actions.add(action)
        }
      } else {
        check(source.id === "dictation", "unsupported_legacy_service")
        if (!speech) continue
        cleanup.defer(await installService(host, directory, digest, source.id, contracts, { localAccount }))
        operations.push(model("voice", { media: z.string().max(900_000).base64() }))
        cleanup.defer(host.bind(org, "gateway", "voice", ({ media }, { signal }) => remote("speech", media, signal)))
        actions.add(transcribe)
        actions.add("gateway.voice@1")
        // The native composer is a reserved host source. Other clients have
        // to declare the speech operation explicitly.
        provider = { name: source.name + " (local Whisper)", action: transcribe, source: "composer" }
        for (const client of review.clients) if (client.permissions.includes(transcribe)) services[client.id].push(transcribe)
        services.composer = [transcribe]
      }
    }
    if (!actions.size) {
      await cleanup.disposeAsync()
      return { binding: null, close: async () => {} }
    }
    if (operations.length) cleanup.defer(host.register({ id: "gateway", operations }))
    const allowed = [...actions]
    host.configure(org, { permitted: allowed })
    host.account(org, actor, { kind: "person", member: actor, allowed })
    host.install(org, app, { allowed })
    const token = host.issue({ org, actor, app, actions: allowed, ttl: 3_600_000 })
    cleanup.defer(() => host.revoke(token))
    async function verify(secret, signal) {
      check(secret === token, "access_denied")
      await remote("confirm", null, signal)
    }
    const endpoint = await listen({
      async discover(secret) {
        await verify(secret)
        return host.discover(secret)
      },
      async invoke(secret, action, input, request, external, options) {
        check(secret === token, "access_denied")
        await remote("verify", null, options.signal)
        const result = await host.invoke(secret, action, input, request, external, options)
        await remote("current", null, options.signal)
        return result
      },
    })
    cleanup.defer(endpoint.close)
    return {
      binding: { origin: endpoint.origin, digest, token, member: actor, scope: "local", provider, services,
        localAccount: { organizationId: org, installation: app } },
      close: () => cleanup.disposeAsync(),
    }
  } catch (error) {
    await cleanup.disposeAsync()
    throw error
  }
}
