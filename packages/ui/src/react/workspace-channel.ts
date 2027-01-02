"use client"

import { useMemo, useSyncExternalStore } from "react"
import type { WorkspaceConnection } from "@openwork/types/extension-workspace"
import {
  workspaceFrameLimit, workspaceProtocol, workspaceWake, type LiveRead, type LiveSession,
} from "@openwork/types/workspace-realtime"

type Channel = ReturnType<typeof createChannel>
type Options = {
  refresh: () => void
  ended: () => void
  enabled?: boolean
  lifetime?: AbortSignal
  presence?: boolean
}
const shared = new WeakMap<object, Map<string, Channel>>()
const quietCheckMs = 5 * 60_000
const deadlineCheckMs = 30_000

function createChannel({ refresh, ended: onEnd, enabled = true, lifetime, presence = false }: Options, dispose: () => void) {
  const listeners = new Set<() => void>()
  const received = new Set<string>()
  const connection = crypto.randomUUID()
  let state: WorkspaceConnection = {
    state: "connecting", transport: "none", reconnects: 0, snapshots: 0, patches: 0, duplicates: 0, fallbacks: 0,
  }
  let socket: WebSocket | undefined
  let handshake: ReturnType<typeof setTimeout> | undefined
  let probe: ReturnType<typeof setTimeout> | undefined
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let recheck: ReturnType<typeof setTimeout> | undefined
  let idle = false
  let checkAt = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let typingEnd: ReturnType<typeof setTimeout> | undefined
  let activity: ReturnType<typeof setTimeout> | undefined
  let active = false
  let ended = false
  let attempts = 0
  let started = 0
  let pending: string | undefined
  let editing: string | undefined
  let typing = false
  let tryAfter = 0

  function update(change: Partial<WorkspaceConnection>) {
    state = { ...state, ...change }
    for (const notify of listeners) notify()
  }
  function disconnect() {
    clearTimeout(handshake)
    clearTimeout(probe)
    probe = undefined
    clearTimeout(idleTimer)
    clearTimeout(recheck)
    clearTimeout(typingEnd)
    clearTimeout(activity)
    typing = false
    clearTimeout(retry)
    const old = socket
    socket = undefined
    pending = undefined
    old?.close()
  }
  function stop() {
    disconnect()
    clearTimeout(expiry)
    editing = undefined
  }
  function revoke(reason: "access-ended" | "update-required" = "access-ended") {
    if (ended) return
    ended = true
    stop()
    onEnd()
    update({ state: reason, transport: "none" })
  }
  function withdrawn() { revoke() }
  function offline() {
    if (ended) return
    disconnect()
    started ||= performance.now()
    update({ state: "offline", transport: "none" })
  }
  function recover() {
    if (ended || !active) return
    if (!socket && tryAfter !== Infinity) tryAfter = 0
    refresh()
  }
  function fallback(refreshNow = true) {
    if (ended) return
    disconnect()
    started ||= performance.now()
    const wait = Math.min(30_000, 500 * 2 ** Math.min(attempts++, 6)) * (0.75 + Math.random() / 2)
    tryAfter = Date.now() + wait
    update({ transport: "poll", state: "reconnecting", fallbacks: state.fallbacks + 1 })
    retry = setTimeout(recover, wait)
    if (refreshNow && active) refresh()
  }
  function markActive() {
    if (!presence || !socket || document.hidden) return
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idle = true
      if (socket) recover()
    }, 120_000)
    if (idle) {
      idle = false
      recover()
    }
  }
  function resume() {
    if (ended || !active) return
    if (socket?.readyState === WebSocket.OPEN && !probe) {
      try { socket.send("ping") } catch { return fallback() }
      probe = setTimeout(() => fallback(), 3000)
    }
    idle = false
    markActive()
    recover()
  }
  function visibility() {
    if (!document.hidden) return resume()
    clearTimeout(idleTimer)
    if (presence && socket && !idle) recover()
  }
  function subscribe(listener: () => void) {
    listeners.add(listener)
    if (!active) {
      active = true
      if (lifetime?.aborted) withdrawn()
      lifetime?.addEventListener("abort", withdrawn, { once: true })
      window.addEventListener("offline", offline)
      window.addEventListener("online", resume)
      window.addEventListener("pageshow", resume)
      document.addEventListener("resume", resume)
      if (presence) {
        document.addEventListener("pointerdown", markActive)
        document.addEventListener("keydown", markActive)
      }
      document.addEventListener("visibilitychange", visibility)
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size) return
      active = false
      window.removeEventListener("offline", offline)
      window.removeEventListener("online", resume)
      window.removeEventListener("pageshow", resume)
      document.removeEventListener("resume", resume)
      document.removeEventListener("pointerdown", markActive)
      document.removeEventListener("keydown", markActive)
      document.removeEventListener("visibilitychange", visibility)
      lifetime?.removeEventListener("abort", withdrawn)
      queueMicrotask(() => {
        if (!active) {
          stop()
          dispose()
        }
      })
    }
  }

  function request(): LiveRead | undefined {
    if (!enabled || ended || lifetime?.aborted || typeof WebSocket === "undefined" || Date.now() < tryAfter) return
    return { v: 1, connection, challenge: pending, ...(editing && { editing, typing }) }
  }
  function listen(live: LiveSession) {
    let current: WebSocket
    try { current = new WebSocket(live.url, [workspaceProtocol, live.proof]) }
    catch { fallback(false); return }
    socket = current
    idle = false
    markActive()
    update({ transport: "socket", state: started ? "recovering" : "connecting", reconnects: state.reconnects + Number(!!started) })
    handshake = setTimeout(() => fallback(), 5000)
    current.addEventListener("message", event => {
      if (current !== socket || ended) return
      const data: unknown = event.data
      if (current.protocol !== workspaceProtocol || typeof data !== "string" || data.length > workspaceFrameLimit) return fallback()
      if (data === "pong") {
        clearTimeout(probe)
        probe = undefined
        return
      }
      let input: unknown
      try { input = JSON.parse(data) } catch { return fallback() }
      const parsed = workspaceWake.safeParse(input)
      if (!parsed.success) return fallback()
      const challenge = parsed.data.challenge
      if (received.has(challenge)) {
        update({ duplicates: state.duplicates + 1 })
        return
      }
      if (pending) return fallback()
      const [oldest] = received
      if (received.size >= 32 && oldest) received.delete(oldest)
      received.add(challenge)
      pending = challenge
      checkAt = performance.now()
      clearTimeout(handshake)
      handshake = setTimeout(() => fallback(), 12_000)
      refresh()
    })
    const lost = () => { if (socket === current) fallback() }
    current.addEventListener("close", lost)
    current.addEventListener("error", lost)
  }

  function accept(input: LiveRead | undefined, live: LiveSession | undefined, mode?: "snapshot" | "patch", deadline?: number) {
    if (ended || lifetime?.aborted) return
    if (mode) update(mode === "snapshot" ? { snapshots: state.snapshots + 1 } : { patches: state.patches + 1 })
    if (!live || !input) {
      if (input && (socket || started)) return fallback(false)
      if (input) {
        disconnect()
        tryAfter = Date.now() + 60_000
      }
      update({ state: "current", transport: "poll" })
      return
    }
    clearTimeout(recheck)
    recheck = setTimeout(recover, deadline === undefined ? quietCheckMs : untilDeadline(deadline))
    if (live.until) {
      const until = live.until
      clearTimeout(expiry)
      function expire() {
        const remaining = until - Date.now()
        if (remaining <= 0) revoke()
        else expiry = setTimeout(expire, Math.min(remaining, 2_147_483_647))
      }
      expire()
      if (ended) return
    }
    if (!socket) {
      if (!input.challenge) listen(live)
      return
    }
    if (input.challenge !== pending || socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > workspaceFrameLimit) return fallback(false)
    try { socket.send(JSON.stringify({ v: 1, type: "ack", proof: live.proof })) }
    catch { return fallback(false) }
    if (!pending) return
    pending = undefined
    attempts = 0
    clearTimeout(handshake)
    update({ state: "current", checks: (state.checks ?? 0) + 1, checkMs: Math.round(performance.now() - checkAt),
      ...(started && { recoveryMs: Math.round(performance.now() - started) }) })
    started = 0
  }
  function setActivity(id?: string, writing = false) {
    if (ended || !socket && id) return
    clearTimeout(typingEnd)
    if (writing && id) typingEnd = setTimeout(() => setActivity(id), 3500)
    if (id === editing && typing === writing) return
    editing = id
    typing = writing
    clearTimeout(activity)
    if (socket) activity = setTimeout(recover, 40)
  }
  return {
    subscribe, read: () => state, request, accept, revoke, setActivity,
    present: () => !document.hidden && !idle,
    ended: () => ended,
    live: () => !!socket && !ended,
    failed() {
      if (ended) return
      if (socket) fallback(false)
      update({ state: "unavailable" })
    },
    legacy() {
      disconnect()
      tryAfter = Infinity
      update({ transport: "poll", fallbacks: state.fallbacks + 1 })
    },
  }
}

function untilDeadline(deadline: number) {
  const remaining = deadline - Date.now()
  const clocksDisagree = remaining < -1000
  return clocksDisagree ? deadlineCheckMs : Math.min(deadlineCheckMs, Math.max(0, remaining)) + 100
}

export function useWorkspaceChannel(owner: object, key: string, options: Options) {
  const { enabled, lifetime, presence } = options
  const channel = useMemo(() => {
    const rooms = shared.get(owner) ?? new Map<string, Channel>()
    shared.set(owner, rooms)
    const current = rooms.get(key)
    if (current) return current
    const created = createChannel(options, () => { if (rooms.get(key) === created) rooms.delete(key) })
    rooms.set(key, created)
    return created
  }, [owner, key, enabled, lifetime, presence])
  const connection = useSyncExternalStore(channel.subscribe, channel.read, channel.read)
  return { channel, connection }
}
