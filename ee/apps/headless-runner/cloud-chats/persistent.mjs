const aliasPattern = /^gwm_[0-7][0-9a-hjkmnp-tv-z]{25}(?:_[0-7][0-9a-hjkmnp-tv-z]{25}){2}$/
const providerID = "openwork-responses"
const pinHeader = "x-openwork-persistent"
const reserved = id => typeof id === "string" && /^ow_(?:persist|behavior)_/.test(id)

export function persistentVariant(value) {
  return typeof value === "string" && /^ow_(?:persist|behavior)_[a-f0-9]{24}$/.test(value)
}

export function persistentPin(value) {
  if (typeof value !== "string") return false
  const match = /^[a-z][a-z0-9-]{0,63}:([1-9][0-9]{0,9}):[a-f0-9]{64}$/.exec(value)
  return !!match && Number(match[1]) <= 0xffffffff
}

function eligible(model) {
  return model.protocol === "openai-responses" && aliasPattern.test(model.id) && !!model.gatewayProviderId
}

export function persistentGrant(model) {
  const { pin, variant } = model.persistent ?? {}
  if (model.provider !== "openai" || !eligible(model) || model.capabilities?.reasoning === false || model.capabilities?.tools === false ||
      !persistentPin(pin) || !persistentVariant(variant) || !variant.startsWith("ow_persist_") ||
      model.variants?.some(choice => reserved(choice.id))) return
  return { pin, variant, ...(model.persistent.scheduled && { scheduled: model.persistent.scheduled }) }
}

export function behaviorGrants(model) {
  if (model.provider !== "openai" || !eligible(model) || !Array.isArray(model.behaviors) ||
      model.behaviors.length > 32 || model.variants?.some(choice => reserved(choice.id))) return []
  return model.behaviors.filter(item => item && persistentPin(item.pin) &&
    typeof item.variant === "string" && /^ow_behavior_[a-f0-9]{24}$/.test(item.variant) &&
    item.plan?.protocol === "openai.responses" && !item.plan.persistent &&
    (!item.plan.effort || (model.capabilities?.reasoning !== false && model.variants?.some(choice => choice.effort === item.plan.effort))) &&
    item.behaviorId === item.plan.id && item.label === item.plan.label &&
    model.behaviors.filter(other => other?.variant === item.variant).length === 1)
}

function sameRoute(a, b) {
  return a.modelID === b.modelID && a.providerID === b.providerID && a.endpoint === b.endpoint &&
    a.gateway === b.gateway && a.variant === b.variant && a.pin === b.pin && JSON.stringify(a.plan ?? a.scheduled) === JSON.stringify(b.plan ?? b.scheduled)
}

export function supportedVariant(model, route) {
  if (!model.enabled || model.providerID !== route.providerID || model.id !== route.modelID) return false
  const choices = model.variants?.filter(choice => choice.id === route.variant)
  return choices?.length === 1 && !choices[0].disabled
}

export function publicVariants(model, routes) {
  if (!Array.isArray(model.variants)) return
  const grants = routes?.filter(route => supportedVariant(model, route))
  model.variants = model.variants.flatMap(choice => {
    if (!reserved(choice.id)) return [choice]
    const grant = grants?.find(entry => entry.variant === choice.id)
    if (!grant) return []
    if (!grant.plan) return [{ id: choice.id, settings: { openworkPersistent: grant.pin } }]
    const { pin, variant, behaviorId, label, description } = grant
    return [{ id: choice.id, settings: { openworkBehavior: { pin, variant, behaviorId, label, description } } }]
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
      if (!providers.has(model.id) || providers.get(model.id) !== model.gatewayProviderId) return []
      return [...(grant ? [grant] : []), ...behaviorGrants(model)]
        .map(choice => ({ ...choice, providerID, modelID: model.id, endpoint, gateway: true }))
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
