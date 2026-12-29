const aliasPattern = /^gwm_[0-7][0-9a-hjkmnp-tv-z]{25}(?:_[0-7][0-9a-hjkmnp-tv-z]{25}){2}$/
const providerID = "openwork-responses"
const pinHeader = "x-openwork-persistent"
const reserved = id => typeof id === "string" && id.startsWith("ow_persist_")

export function persistentVariant(value) {
  return typeof value === "string" && /^ow_persist_[a-f0-9]{24}$/.test(value)
}

export function persistentPin(value) {
  if (typeof value !== "string") return false
  const match = /^[a-z][a-z0-9-]{0,63}:([1-9][0-9]{0,9}):[a-f0-9]{64}$/.exec(value)
  return !!match && Number(match[1]) <= 0xffffffff
}

function eligible(model) {
  return model.protocol === "openai-responses" && aliasPattern.test(model.id) && !!model.gatewayProviderId &&
    model.capabilities?.reasoning !== false && model.capabilities?.tools !== false
}

export function persistentGrant(model) {
  const { pin, variant } = model.persistent ?? {}
  if (model.provider !== "openai" || !eligible(model) || !persistentPin(pin) || !persistentVariant(variant) ||
      model.variants?.some(choice => reserved(choice.id))) return
  return { pin, variant }
}

function sameRoute(a, b) {
  return a.modelID === b.modelID && a.providerID === b.providerID && a.endpoint === b.endpoint &&
    a.gateway === b.gateway && a.variant === b.variant && a.pin === b.pin
}

export function supportedVariant(model, route) {
  if (!model.enabled || model.providerID !== route.providerID || model.id !== route.modelID) return false
  const choices = model.variants?.filter(choice => choice.id === route.variant)
  return choices?.length === 1 && !choices[0].disabled
}

export function publicVariants(model, routes) {
  if (!Array.isArray(model.variants)) return
  const grant = routes?.find(route => supportedVariant(model, route))
  model.variants = model.variants.flatMap(choice => {
    if (!reserved(choice.id)) return [choice]
    return choice.id === grant?.variant ? [{ id: choice.id, settings: { openworkPersistent: grant.pin } }] : []
  })
}

export function persistentSignal(request, body, policy) {
  if (body?.openworkPersistent !== undefined) return
  const pin = request.headers.get(pinHeader)
  const reasoning = body?.reasoning
  const persistent = reasoning?.experimental?.persistent
  const clocks = Array.isArray(body?.tools) && body.tools.filter(tool => tool?.type === "clock")
  if (pin === null && persistent === undefined && !clocks?.length) return request.signal
  if (!persistentPin(pin) || persistent?.deadline !== "24h" || reasoning.effort !== undefined ||
      request.headers.has("x-opencode-parent-session-id") || request.headers.has("x-parent-session-id") ||
      body.store !== false || clocks?.length !== 1) return
  const signal = policy?.signalFor(request.headers.get("x-opencode-session-id"), request.url, body.model, pin)
  if (signal && !signal.aborted) return AbortSignal.any([signal, request.signal])
}

export function createPersistentPolicy(catalog, endpoint, loadCatalog) {
  const providers = new Map(catalog.models.filter(eligible).map(model => [model.id, model.gatewayProviderId]))
  if (!providers.size) return
  const active = new Map()
  let reload
  let pending
  let notify

  function resolve(live) {
    return live?.models.flatMap(model => {
      const grant = persistentGrant(model)
      if (!grant || providers.get(model.id) !== model.gatewayProviderId) return []
      return [{ ...grant, providerID, modelID: model.id, endpoint, gateway: true }]
    }) ?? []
  }

  let routes = []

  async function refresh() {
    const next = resolve(await loadCatalog().catch(() => null))
    if (next.length === routes.length && next.every((route, index) => sameRoute(route, routes[index]))) return
    routes = next
    for (const turn of active.values()) {
      if (!routes.some(route => sameRoute(route, turn.route))) turn.cancel.abort()
    }
    try {
      await reload?.()
    } catch {
      routes = []
    }
  }

  return {
    attach(fn) { reload = fn },
    rest: true,
    onQueue(listener) {
      notify = listener
      return () => { notify = undefined }
    },
    queued(sessionID, messageID) { notify?.(sessionID, messageID) },
    get routes() { return routes },
    refresh() {
      pending ??= refresh().finally(() => { pending = undefined })
      return pending
    },
    async authorize(route, signal, sessionID) {
      if (!sessionID || signal.aborted || !routes.some(candidate => sameRoute(candidate, route))) return false
      const latest = resolve(await loadCatalog(signal).catch(() => null))
      if (signal.aborted || !latest.some(candidate => sameRoute(candidate, route)) ||
          !routes.some(candidate => sameRoute(candidate, route))) return false
      const current = active.get(sessionID)
      if (current) return !current.signal.aborted && current.lifetime === signal && sameRoute(route, current.route)
      const cancel = new AbortController()
      const lifetime = AbortSignal.any([signal, cancel.signal])
      active.set(sessionID, { route, signal: lifetime, cancel, lifetime: signal })
      signal.addEventListener("abort", () => active.delete(sessionID), { once: true })
      return true
    },
    signalFor(sessionID, url, modelID, pin) {
      const turn = active.get(sessionID)
      if (turn && turn.route.endpoint === url && turn.route.modelID === modelID && turn.route.pin === pin &&
          routes.some(route => sameRoute(route, turn.route))) return turn.signal
    },
  }
}
