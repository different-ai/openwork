import { randomUUID } from "node:crypto"
import { check, createHost, fingerprint, issueSecret, listen, operation, z } from "../index.mjs"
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
export async function serveModules({ directory, digest, database, localAccount, speech, inference, grants = [] }, remote) {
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
    const delegated = []
    const agentId = "chat-" + randomUUID()
    check(Array.isArray(grants) && grants.length <= 64 && new Set(grants).size === grants.length, "invalid_tool_grant")
    let provider = null
    if (inference) {
      operations.push(model("chat", { text: z.string().min(1).max(16_384) }))
      cleanup.defer(host.bind(org, "gateway", "chat", ({ text }, { signal }) => remote("generate", text, signal)))
    }
    for (const source of review.services) {
      if (source.functions) {
        const selected = source.functions.filter(fn => fn.tool && grants.includes(source.id + "." + fn.name))
        for (const fn of selected) {
          delegated.push({ source: source.id, export: fn.name, action: fn.action })
          actions.add(fn.action)
        }
        const delegate = !selected.length ? undefined : {
          ...localAccount, actorId: agentId,
          permissions: source.permissions.filter(key => key === "identity.read" || key === "storage.read"),
        }
        const typed = await installFunctions(host, directory, digest, source.id, {
          localAccount, permissions, tools: selected.map(fn => fn.name), delegate,
          beforeCommit: signal => remote("confirm", null, signal),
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
    check(delegated.length === grants.length, "invalid_tool_grant")
    // A client-only release still needs an authenticated, revocable inventory.
    // Never mint an operation credential or register a dummy action for it.
    const empty = actions.size === 0
    if (operations.length && !empty) cleanup.defer(host.register({ id: "gateway", operations }))
    const allowed = [...actions]
    host.configure(org, { permitted: allowed })
    host.account(org, actor, { kind: "person", member: actor, allowed })
    host.install(org, app, { allowed })
    const ttl = 3_600_000
    const expires = Date.now() + ttl
    const token = empty ? issueSecret() : host.issue({ org, actor, app, actions: allowed, ttl })
    if (!empty) cleanup.defer(() => host.revoke(token))
    let agent
    if (delegated.length) {
      const granted = delegated.map(row => row.action)
      host.account(org, agentId, { kind: "agent", member: actor, allowed: granted })
      const credential = host.issue({ org, actor: agentId, app, actions: granted, ttl: 3_600_000 })
      cleanup.defer(() => host.revoke(credential))
      agent = {
        token: credential, grants: delegated,
        identity: { org, actor: agentId, app, kind: "agent", member: actor },
      }
    }
    function assertBound(secret) {
      check(secret === token || (agent && secret === agent.token), "access_denied")
    }
    async function verify(secret, signal) {
      assertBound(secret)
      await remote("confirm", null, signal)
    }
    const endpoint = await listen({
      async discover(secret) {
        await verify(secret)
        if (empty) {
          check(Date.now() < expires, "invalid_credential")
          return { identity: { org, actor, app, kind: "person", member: actor }, operations: [] }
        }
        return host.discover(secret)
      },
      async invoke(secret, action, input, request, external, options) {
        assertBound(secret)
        check(!empty, "access_denied")
        await remote("verify", null, options.signal)
        const result = await host.invoke(secret, action, input, request, external, options)
        await remote("current", null, options.signal)
        return result
      },
    })
    cleanup.defer(endpoint.close)
    return {
      agent,
      binding: { origin: endpoint.origin, digest, token, member: actor, scope: "local", provider, services,
        localAccount: { organizationId: org, installation: app } },
      close: () => cleanup.disposeAsync(),
    }
  } catch (error) {
    await cleanup.disposeAsync()
    throw error
  }
}
