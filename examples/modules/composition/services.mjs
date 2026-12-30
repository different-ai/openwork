import { createHost, check, listen, z } from "../../../packages/module-host/index.mjs"
import { readRelease } from "../../../packages/module-host/source/release.mjs"
import { installService, installFunctions } from "../../../packages/module-host/source/server.mjs"
import { gateway } from "../workbench/gateway.mjs"
import { daybook, localSpeech } from "../workbench/sound/notes.mjs"
import { installBoard } from "./adapters/board.mjs"
import { sales } from "./sales/service.mjs"
import { denGateway } from "./den-gateway.mjs"

const contracts = {
  transcribe: {
    title: "Transcribe a short recording", version: 1, visibility: "external",
    input: z.strictObject({ clip: z.string().min(32).max(900_000).base64() }),
    output: z.strictObject({ text: z.string().trim().min(1).max(16_384), operation: z.string().regex(/^[a-f0-9]{64}$/) }),
    permitted: ["gateway.voice@1"], authorize: ctx => ctx.identity.kind === "person",
  },
}

export async function startServices({ directory, digest, filename, speech, fixture, denVoice, board, inference, limit = 60, actor = "seller", scope = "local" }) {
  const { review } = readRelease(directory, digest)
  const org = review.organizationId
  check(scope === "local" ? org === "local" : org === scope.organizationId && actor === scope.userId, "wrong_organization")
  const host = createHost({ filename })
  const cleanup = new AsyncDisposableStack()
  cleanup.defer(host.close)
  try {
    const app = "workspace"
    check(!denVoice || (!speech && !fixture && scope !== "local"), "invalid_voice_binding")
    host.register(denVoice ? denGateway(scope, denVoice) : gateway)
    host.register(daybook)
    host.register(sales)
    const services = Object.fromEntries(review.clients.map(source => [source.id, source.permissions]))
    const provider = review.services.find(item => item.id === "dictation" && !item.functions)
    const transcribe = speech ? localSpeech(speech) : fixture
    const live = provider && (denVoice || transcribe)
    const action = "dictation.transcribe@1"
    const source = "composer"
    const clips = []
    check(!board || (scope === "local" && services.board?.includes("board.list@1")), "board_not_installed")
    const api = []
    for (const spec of review.services.filter(item => item.functions)) {
      check(scope === "local", "local_demo_only")
      const permissions = ["identity.read", "storage.read", "storage.write", "blobs.read", "blobs.write"]
      if (inference) permissions.push("models.generate")
      const functions = await installFunctions(host, directory, digest, spec.id, { permissions })
      api.push(...functions.actions, ...functions.dependencies)
      cleanup.defer(functions.uninstall)
    }
    const allowed = [
      ...new Set(api),
      ...(board ? installBoard(host, org, actor, board) : []),
      "sales.board@1", "sales.log@1", "sales.approve@1", "daybook.list@1", "daybook.open@1", "daybook.save@1", "daybook.mark@1",
      ...(denVoice ? [] : ["gateway.usage@1"]), ...(live ? [action, "gateway.voice@1"] : []),
    ]
    const route = { name: "transcriber", access: "private", purpose: ["voice"], cents: 3 }
    const routes = [route]
    if (inference) {
      check(scope === "local" && api.includes("gateway.chat@1"), "inference_not_requested")
      routes.push({ name: "inference", access: "private", purpose: ["chat"], cents: 1 })
      cleanup.defer(host.bind(org, "gateway", "inference", inference))
    }
    let boardMoves = true
    let reviewers = []
    const configure = () => host.configure(org, {
      permitted: boardMoves ? allowed : allowed.filter(action => action !== "board.move@1"), rules: {
      sales: { reviewers }, gateway: { privateOnly: true, cap: limit, preferEconomyAt: limit, routes },
    } })
    configure()
    const account = active => host.account(org, actor, { kind: "person", member: actor, active, allowed })
    account(true)
    host.install(org, app, { allowed })
    let uninstall
    if (live) {
      services[source] = [action]
      uninstall = await installService(host, directory, digest, "dictation", contracts)
      if (!denVoice) host.bind(org, "gateway", route.name, async ({ mode, operation, access, payload, ceiling }, { signal }) => {
        check(mode === "voice" && access === "private" && ceiling === route.cents, "wrong_route")
        const bytes = Buffer.from(payload.media, "base64")
        check(bytes.length > 40 && bytes.readUInt32BE(0) === 0x1a45dfa3, "invalid_audio")
        clips.push(bytes.length)
        bytes.fill(0)
        const reply = await transcribe({ clip: payload.media }, { signal })
        return { operation, result: reply.text, cents: route.cents }
      })
    }
    const token = host.issue({ org, actor, app, actions: allowed, ttl: 3_600_000 })
    const server = await listen(host)
    cleanup.defer(server.close)
    const binding = { origin: server.origin, digest, token, member: actor, scope, services,
      provider: live ? { name: provider.name + (denVoice ? " (AI Gateway)" : speech ? " (local Whisper)" : " (test fixture)"), action, source } : null }
    return {
      binding, clips, uninstall,
      usage: () => host.invoke(token, "gateway.usage@1", {}),
      invoke: (action, input, request) => host.invoke(token, action, input, request, true),
      authorizeReviewer: active => { reviewers = active ? [actor] : []; configure() },
      restrictBoard: () => { boardMoves = false; configure() },
      revoke: () => account(false),
      close: () => cleanup.disposeAsync(),
    }
  } catch (error) { await cleanup.disposeAsync(); throw error }
}
