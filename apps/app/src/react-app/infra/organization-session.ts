import { hashKey } from "@tanstack/react-query"
import {
  isDenSessionSnapshotCurrent,
  type DenClient,
  type DenOrganizationContext,
  type DenSettings,
  type DenUser,
} from "@/app/lib/den"
import { readOrgSelectionPending } from "@/app/lib/den-sign-in-intent"

export type OrganizationSession = {
  scopeKey: string
  invitationVisit: object
  organizationId: string
  principalId: string
  memberId: string
  baseUrl: string
  apiBaseUrl: string
  user: DenUser
  context: DenOrganizationContext
  isCurrent: () => boolean
  fetch: (path: string, init?: RequestInit, timeoutMs?: number) => Promise<Response>
  readOrganization: (representation: "settings" | "full", signal?: AbortSignal) => Promise<DenOrganizationContext>
}

export type OrganizationVerification = {
  verify: (client: DenClient) => Promise<void>
  cancel: () => void
}

export function organizationAccessKey(context: DenOrganizationContext) {
  const { currentMember, deploymentCapabilities, capabilities, features, entitlements, plan, canManageDeploymentServices } = context
  const { serviceReadiness, ...deployment } = deploymentCapabilities
  return hashKey([
    context.organization.id, currentMember.id, currentMember.userId, currentMember.role, currentMember.isOwner,
    currentMember.permissions, currentMember.openworkWeb, context.currentMemberTeams, deployment, capabilities,
    features, entitlements, plan, canManageDeploymentServices,
  ])
}

function staleScope() {
  return new DOMException("Your organization access changed.", "AbortError")
}

function requiresVerification(value: unknown) {
  return value !== null && typeof value === "object" && "error" in value && value.error === "reauth"
}

export function createOrganizationScope(input: {
  settings: DenSettings
  client: DenClient
  organizationId: string
  accessKey: string
  current: () => boolean
  denied: (status: number) => void
}) {
  const scopeKey = crypto.randomUUID()
  const { organizationId, client, settings, accessKey } = input
  let controller = new AbortController()
  let verification: OrganizationVerification | null = null
  let verifiedClient: DenClient | null = null
  const listeners = new Set<() => void>()
  const notify = () => { for (const changed of listeners) changed() }
  const isCurrent = () => !controller.signal.aborted && !readOrgSelectionPending().pending
    && isDenSessionSnapshotCurrent(settings) && input.current()

  function check(signal: AbortSignal) {
    signal.throwIfAborted()
    if (!isCurrent()) throw staleScope()
  }

  function scopedSignal(signal?: AbortSignal | null) {
    return signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  }

  async function readContext(source: DenClient, representation: "settings" | "full", signal: AbortSignal) {
    check(signal)
    const context = await source.readOrganization({ organizationId, representation, signal })
    check(signal)
    if (organizationAccessKey(context) !== accessKey) {
      input.denied(403)
      throw staleScope()
    }
    return context
  }

  function verify(signal: AbortSignal, location: string) {
    if (verification || location !== window.location.href) return Promise.resolve(null)
    return new Promise<DenClient | null>(resolve => {
      const timer = setTimeout(cancel, 5 * 60_000)
      function finish(client: DenClient | null) {
        if (verification?.cancel !== cancel) return
        clearTimeout(timer)
        signal.removeEventListener("abort", cancel)
        window.removeEventListener("popstate", cancel)
        window.removeEventListener("hashchange", cancel)
        verification = null
        notify()
        resolve(client)
      }
      function cancel() { finish(null) }
      verification = {
        cancel,
        verify: async nextClient => {
          check(signal)
          if (location !== window.location.href) return cancel()
          await readContext(nextClient, "settings", signal)
          if (location !== window.location.href) return cancel()
          finish(nextClient)
        },
      }
      signal.addEventListener("abort", cancel, { once: true })
      window.addEventListener("popstate", cancel)
      window.addEventListener("hashchange", cancel)
      notify()
    })
  }

  async function request(path: string, init?: RequestInit, timeoutMs?: number) {
    const signal = scopedSignal(init?.signal)
    const location = window.location.href
    check(signal)
    const send = (source: DenClient) => source.requestOrganization(organizationId, path, { ...init, signal }, timeoutMs)
    let response = await send(verifiedClient ?? client)
    check(signal)
    if (response.status === 403 && requiresVerification(await response.clone().json().catch(() => null))) {
      check(signal)
      const nextClient = await verify(signal, location)
      check(signal)
      if (!nextClient || location !== window.location.href) {
        return Response.json({ error: "verification_cancelled", message: "Verification cancelled. Your change was not saved." }, { status: 403 })
      }
      verifiedClient = nextClient
      response = await send(nextClient)
      check(signal)
    }
    if (response.status === 401 || response.status === 403) input.denied(response.status)
    return response
  }

  return {
    scopeKey,
    isCurrent,
    fetch: request,
    readOrganization: (representation: "settings" | "full", signal?: AbortSignal) =>
      readContext(verifiedClient ?? client, representation, scopedSignal(signal)),
    getVerification: () => verification,
    subscribe: (changed: () => void) => {
      if (controller.signal.aborted) controller = new AbortController()
      listeners.add(changed)
      return () => {
        listeners.delete(changed)
        if (!listeners.size) {
          controller.abort()
          verification?.cancel()
          verifiedClient = null
        }
      }
    },
  }
}
