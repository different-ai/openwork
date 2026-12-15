import { readDenSettings, type DenSettings } from "@/app/lib/den"
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events"
import type { RemoteTranscriptMessage, RemoteTranscriptPage, RemoteTranscriptPart } from "@/lib/remote-session-thread"
import { getVerifiedDenIdentity, subscribeVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context"
import { CLOUD_INVENTORY_CHANGED_EVENT } from "@/react-app/infra/org-feature-polling"
import { cloudSessionDraftScope } from "../sync/draft-store"

export type CloudChatAddress = { org: string; scope: string; sessionId: string }
export type CloudChatSnapshot = { page: RemoteTranscriptPage; at: number }

const TTL_MS = 30_000
const MAX_SNAPSHOTS = 8
const MAX_PAGE_BYTES = 512 * 1024
const MAX_INVALIDATIONS = 64
const MAX_SESSION_ID_LENGTH = 240

function snapshotPage(page: RemoteTranscriptPage): RemoteTranscriptPage | null {
  let remaining = MAX_PAGE_BYTES
  function keep(value: object) {
    remaining -= 64
    for (const field of Object.values(value)) {
      remaining -= typeof field === "string" ? 3 * field.length : 8
    }
    return remaining >= 0
  }

  const { title, nextCursor, hasEarlier, messageCount } = page
  const copy: RemoteTranscriptPage = {
    title, nextCursor, messages: [], pending: null,
    ...(hasEarlier === undefined ? {} : { hasEarlier }),
    ...(messageCount === undefined ? {} : { messageCount }),
  }
  if (!keep(copy)) return null
  for (const { id, role, text, steps, error, createdAt, completedAt, parts, files } of page.messages) {
    const message: RemoteTranscriptMessage = { id, role, text, steps, error, createdAt, completedAt, parts: [] }
    if (!keep(message)) return null
    for (const part of parts) {
      let copyPart: RemoteTranscriptPart
      if (part.type === "tool") {
        const { type, id, name, status, title, input, output, error, truncated, startedAt, endedAt } = part
        copyPart = { type, id, name, status, title, input, output, error, truncated, startedAt, endedAt }
      } else if (part.type === "reasoning") {
        copyPart = { type: "reasoning", text: part.text, durationMs: part.durationMs }
      } else {
        copyPart = { type: "text", text: part.text }
      }
      if (!keep(copyPart)) return null
      message.parts.push(Object.freeze(copyPart))
    }
    if (files) {
      message.files = []
      for (const file of files) {
        const metadata = file && { name: file.name, mime: file.mime, ...(file.path === undefined ? {} : { path: file.path }) }
        if (!keep(metadata ?? {})) return null
        message.files.push(metadata && Object.freeze(metadata))
      }
      Object.freeze(message.files)
    }
    Object.freeze(message.parts)
    copy.messages.push(Object.freeze(message))
  }
  Object.freeze(copy.messages)
  return Object.freeze(copy)
}

function createStore(browser: Window) {
  const snapshots = new Map<string, CloudChatSnapshot>()
  const invalidations = new Map<string, number>()
  let epoch = 0
  let floor = 0
  let expiryTimer: number | undefined
  let identity = getVerifiedDenIdentity()
  let scope = cloudSessionDraftScope(identity)
  let endpoint: { baseUrl: string; apiBaseUrl: string | undefined; org: string } | null = null
  let matchesCredential: ((settings: DenSettings) => boolean) | undefined
  let verifiedCredentialChanged = false

  function clear() {
    floor = ++epoch
    invalidations.clear()
    snapshots.clear()
    if (expiryTimer !== undefined) browser.clearTimeout(expiryTimer)
    expiryTimer = undefined
  }

  function expire() {
    if (expiryTimer !== undefined) browser.clearTimeout(expiryTimer)
    expiryTimer = undefined
    const now = Date.now()
    let deadline = Infinity
    for (const [id, snapshot] of snapshots) {
      if (snapshot.at > now || snapshot.at + TTL_MS <= now) snapshots.delete(id)
      else deadline = Math.min(deadline, snapshot.at + TTL_MS)
    }
    if (Number.isFinite(deadline)) expiryTimer = browser.setTimeout(expire, deadline - now)
  }

  function sync() {
    const nextIdentity = getVerifiedDenIdentity()
    if (nextIdentity !== identity) {
      clear()
      identity = nextIdentity
      scope = cloudSessionDraftScope(identity)
      matchesCredential = undefined
      verifiedCredentialChanged = false
    }

    let settings: DenSettings
    try {
      settings = readDenSettings()
    } catch {
      clear()
      return false
    }
    const org = settings.activeOrgId?.trim() ?? ""
    if (
      !endpoint || endpoint.baseUrl !== settings.baseUrl || endpoint.apiBaseUrl !== settings.apiBaseUrl || endpoint.org !== org
    ) {
      if (endpoint && matchesCredential) verifiedCredentialChanged = true
      clear()
      endpoint = { baseUrl: settings.baseUrl, apiBaseUrl: settings.apiBaseUrl, org }
    }
    if (matchesCredential && !matchesCredential(settings)) {
      clear()
      verifiedCredentialChanged = true
      matchesCredential = undefined
    }
    const token = settings.authToken?.trim()
    if (verifiedCredentialChanged || !token || !settings.baseUrl || !scope || identity?.organizationId !== org) return false
    matchesCredential ??= (candidate) => candidate.authToken?.trim() === token
    return true
  }

  function current(address: CloudChatAddress) {
    return sync() && address.org === endpoint?.org && address.scope === scope
      && address.sessionId.length > 0 && address.sessionId.length <= MAX_SESSION_ID_LENGTH
  }

  subscribeVerifiedDenIdentity(sync)
  browser.addEventListener(CLOUD_INVENTORY_CHANGED_EVENT, clear)
  browser.addEventListener(denSettingsChangedEvent, sync)
  browser.addEventListener(denSessionUpdatedEvent, () => {
    clear()
    sync()
  })
  browser.addEventListener("storage", (event) => {
    if (event.key === null || event.key.startsWith("openwork.den.")) {
      clear()
      sync()
    }
  })

  return {
    current,
    clear,
    peek(address: CloudChatAddress) {
      if (!current(address)) return null
      const id = address.sessionId
      const snapshot = snapshots.get(id)
      if (!snapshot) return null
      const age = Date.now() - snapshot.at
      snapshots.delete(id)
      if (age < 0 || age >= TTL_MS) return null
      snapshots.set(id, snapshot)
      return snapshot
    },
    remember(address: CloudChatAddress, page: RemoteTranscriptPage, at: number) {
      if (!current(address)) return
      const age = Date.now() - at
      if (!Number.isFinite(age) || age < 0 || age >= TTL_MS) return
      const copy = snapshotPage(page)
      snapshots.delete(address.sessionId)
      if (copy) snapshots.set(address.sessionId, Object.freeze({ page: copy, at }))
      expire()
      if (snapshots.size > MAX_SNAPSHOTS) {
        const oldest = snapshots.keys().next()
        if (!oldest.done) snapshots.delete(oldest.value)
      }
    },
    forget(address: CloudChatAddress) {
      if (!current(address)) return
      const id = address.sessionId
      snapshots.delete(id)
      invalidations.delete(id)
      invalidations.set(id, ++epoch)
      if (invalidations.size > MAX_INVALIDATIONS) {
        const oldest = invalidations.entries().next()
        if (!oldest.done) {
          const [key, version] = oldest.value
          floor = version
          invalidations.delete(key)
        }
      }
      expire()
    },
    epoch(address: CloudChatAddress) {
      return current(address) ? invalidations.get(address.sessionId) ?? floor : epoch
    },
  }
}

let stores: WeakMap<Window, ReturnType<typeof createStore>> | undefined

function browserStore() {
  if (typeof window === "undefined") return undefined
  stores ??= new WeakMap()
  let store = stores.get(window)
  if (!store) {
    store = createStore(window)
    stores.set(window, store)
  }
  return store
}

export function peekCloudChat(address: CloudChatAddress): CloudChatSnapshot | null {
  return browserStore()?.peek(address) ?? null
}

export function rememberCloudChat(address: CloudChatAddress, page: RemoteTranscriptPage, at = Date.now()): void {
  browserStore()?.remember(address, page, at)
}

export function forgetCloudChat(address: CloudChatAddress): void {
  browserStore()?.forget(address)
}

export function clearCloudChats(): void {
  if (typeof window !== "undefined") stores?.get(window)?.clear()
}

export function cloudChatEpoch(address: CloudChatAddress): number {
  return browserStore()?.epoch(address) ?? 0
}

export function currentCloudChat(address: CloudChatAddress): boolean {
  return browserStore()?.current(address) ?? false
}
