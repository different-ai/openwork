import { maximumCompletionCost, memberSharedLimit, reserveMemberBudget, settleMemberBudget } from "../member/shared-budget.js"
import { and, eq, gt, lte, or, sql } from "@openwork-ee/den-db/drizzle"
import {
  FreeAutoSafetyCaseTable as SafetyCase, FreeAutoSafetyMemberTable as SafetyMember, FreeAutoSafetyPauseTable as Pause, DesktopFreeProofNonceTable as Nonce, AnonymousInferenceIdentityTable as Identity,
  AnonymousInferenceUsageBucketTable as GuestBucket, AnonymousInferenceUsageTable as GuestUsage,
  InferenceFreeUsageBucketTable as MemberBucket, InferenceFreeUsageTable as MemberUsage,
  freeAutoLimitId, freeAutoObservationRateId, recordFreeAutoLimit,
} from "@openwork-ee/den-db"
import { freeInferenceWindow, INFERENCE_FREE_MODEL_ID, INFERENCE_USAGE_CONVERSION_FACTOR } from "@openwork/types/den/inference"
import { DESKTOP_FREE_PROOF_CLOCK_SKEW_MS, type DesktopFreeAccessStatus } from "@openwork/free-auto"
import { rampedDeviceAmount } from "@openwork/free-auto/accounting"
import { freeIdentityHash, freePrincipalHash, memberFreePrincipalAllowed, type FreePrincipal } from "./principal.js"
import type { AutoConfig } from "./config.js"
import { db, freeAutoDatabase } from "../../db.js"
import { createFreeCapacity, FreeAutoBusyError, type FreeCapacity } from "./capacity.js"

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
export type FreeAllowanceFamily = "anonymous" | "member"
export type FreeUsageReceipt = { eventId: string; model: string; amount: number; inputTokens: number; cachedInputTokens: number; outputTokens: number }
export type FreeWindow = { id: string; scope: "member" | "installation" | "global"; identity: string;
  window: "weekly" | "daily" | "monthly"; start: Date; end: Date; limit: number }
export type FreeAdmission = { ok: true; windows: FreeWindow[]; reserved?: boolean } | { ok: false; code: string }

export function freeUsageBucketId(scope: string, identity: string, window: string, start: Date) {
  return freeIdentityHash("free", ["usage", scope, identity, window, start.toISOString()].join(":"))
}
function stableId(parts: string[]) { return freeIdentityHash("free", parts.join(":")) }
export function validFreeReceipt(receipt: FreeUsageReceipt | null): receipt is FreeUsageReceipt {
  return Boolean(receipt && receipt.eventId && receipt.eventId.length <= 255 && receipt.model === INFERENCE_FREE_MODEL_ID
    && [receipt.amount, receipt.inputTokens, receipt.cachedInputTokens, receipt.outputTokens].every((value) => Number.isSafeInteger(value) && value >= 0)
    && receipt.cachedInputTokens <= receipt.inputTokens)
}
function isDuplicate(error: unknown): boolean {
  for (let current = error; current; current = (current as { cause?: unknown }).cause) {
    if ((current as { code?: unknown }).code === "ER_DUP_ENTRY") return true
  }
  return false
}

const MEMBER_LIMIT_CODES = new Set(["anonymous_limit_exceeded", "free_org_budget_exhausted", "free_founder_budget_exhausted", "free_desktop_budget_exhausted"])

export function freeLimitObservationWindow(principal: FreePrincipal, result: { personalLimit: Pick<FreeWindow, "start"> | null; code: string | null; now: Date }) {
  if (result.personalLimit) return { start: result.personalLimit.start }
  if (principal.kind === "member" && result.code && MEMBER_LIMIT_CODES.has(result.code)) return { start: freeInferenceWindow(result.now).start }
  return null
}

let sharedCapacity: FreeCapacity | undefined
function processCapacity(config: AutoConfig) {
  sharedCapacity ??= createFreeCapacity({ maxActive: config.maxConcurrent, maxQueued: config.maxQueued })
  return sharedCapacity
}

const observationCapacity = createFreeCapacity({ maxActive: 4, maxQueued: 32 })
const OBSERVATION_MEMORY = 20_000
const OBSERVATION_WAIT_MS = 1_000
const settledObservations = new Set<string>()
function rememberObservation(key: string) {
  settledObservations.add(key)
  if (settledObservations.size > OBSERVATION_MEMORY) {
    const oldest = settledObservations.values().next().value
    if (oldest !== undefined) settledObservations.delete(oldest)
  }
}

export function createFreeAllowanceStore(config: AutoConfig, family: FreeAllowanceFamily, database: typeof db = freeAutoDatabase(), capacity: FreeCapacity = processCapacity(config)) {
  const owns = (principal: FreePrincipal) => principal.kind === (family === "member" ? "member" : "installation")

  async function identityActivity(tx: Tx, principal: FreePrincipal, now: Date) {
    if (principal.kind !== "installation" || principal.deviceless) return 0
    await tx.insert(Identity).values({ id: principal.id, first_seen_at: now, last_seen_at: now, active_ms: 0 }).onDuplicateKeyUpdate({ set: { id: sql`${Identity.id}` } })
    const [existing] = await tx.select().from(Identity).where(eq(Identity.id, principal.id)).limit(1).for("update")
    if (!existing) throw new Error("Free accounting identity unavailable")
    const gap = now.getTime() - existing.last_seen_at.getTime()
    const activeMs = existing.active_ms + (gap > 0 && gap <= config.activityMaxGapMs ? gap : 0)
    if (gap > 0) await tx.update(Identity).set({ last_seen_at: now, active_ms: activeMs }).where(eq(Identity.id, principal.id))
    return activeMs
  }
  function windows(principal: FreePrincipal, now: Date, activeMs: number): FreeWindow[] {
    const weekly = freeInferenceWindow(now)
    const day = { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())),
      end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)) }
    const identity = freePrincipalHash(principal)
    const untagged: Array<Omit<FreeWindow, "id">> = principal.kind === "installation" && principal.untaggedIpHash
      ? [{ scope: "installation", identity: freeIdentityHash("untagged-ip", principal.untaggedIpHash), window: "daily", ...day, limit: config.untaggedIpDailyAmount },
          { scope: "global", identity: "global-untagged", window: "daily", ...day, limit: config.untaggedGlobalDailyAmount }]
      : []
    const values: Array<Omit<FreeWindow, "id">> = principal.kind === "member"
      ? [{ scope: "member", identity, window: "weekly", ...weekly, limit: config.member.weeklyLimitAmount }]
      : [
          ...(principal.deviceless ? [] : [{ scope: "installation" as const, identity, window: "weekly" as const, ...weekly, limit: rampedDeviceAmount(config, activeMs) }]),
          ...untagged,
          { scope: "global", identity: "global", window: "daily", ...day, limit: config.globalDailyAmount },
          { scope: "global", identity: "global", window: "monthly", start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
            end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)), limit: config.globalMonthlyAmount },
        ]
    return values.map((value) => ({ ...value, id: freeUsageBucketId(value.scope, value.identity, value.window, value.start) }))
  }
  async function used(tx: Tx, window: FreeWindow) {
    const table = family === "member" ? MemberBucket : GuestBucket
    const [row] = await tx.select({ used: table.used_amount }).from(table).where(eq(table.id, window.id)).limit(1)
    return row?.used ?? 0
  }
  async function addUsage(tx: Tx, window: FreeWindow, amount: number) {
    const row = { id: window.id, identity_hash: window.identity, window_start_at: window.start, window_end_at: window.end, limit_amount: window.limit, used_amount: amount }
    if (family === "member") {
      await tx.insert(MemberBucket).values(row).onDuplicateKeyUpdate({ set: { used_amount: sql`${MemberBucket.used_amount} + ${amount}`, limit_amount: window.limit } })
    } else {
      await tx.insert(GuestBucket).values({ ...row, scope: window.scope as "installation" | "global", window_type: window.window })
        .onDuplicateKeyUpdate({ set: { used_amount: sql`${GuestBucket.used_amount} + ${amount}`, limit_amount: window.limit } })
    }
  }
  async function check(tx: Tx, principal: FreePrincipal, now: Date) {
    const all = windows(principal, now, await identityActivity(tx, principal, now))
    let allowance: DesktopFreeAccessStatus["allowance"] = null
    let code: string | null = null
    let personalLimit: FreeWindow | null = null
    for (const window of all) {
      const total = await used(tx, window)
      if (window.scope !== "global") allowance = { limitUsd: window.limit / INFERENCE_USAGE_CONVERSION_FACTOR, usedUsd: total / INFERENCE_USAGE_CONVERSION_FACTOR,
        remainingUsd: Math.max(0, window.limit - total) / INFERENCE_USAGE_CONVERSION_FACTOR, resetsAt: window.end.toISOString() }
      if (!code && total >= window.limit) code = window.scope === "global" ? "anonymous_capacity_exceeded" : "anonymous_limit_exceeded"
      if (!personalLimit && window.scope !== "global" && window.limit > 0 && total >= window.limit) personalLimit = window
    }
    return { windows: all, allowance, code, personalLimit, now }
  }

  async function observeLimit(principal: FreePrincipal, result: { personalLimit: Pick<FreeWindow, "start"> | null; code: string | null; now: Date }) {
    const window = freeLimitObservationWindow(principal, result)
    if (!window) return
    const subjectHash = principal.kind === "member" ? freePrincipalHash(principal) : principal.journeyHash ?? (!principal.deviceless ? freePrincipalHash(principal) : null)
    if (!subjectHash) return
    const audience = principal.kind === "member" ? "member" : "guest"
    const observationRateHash = principal.kind === "installation" ? principal.observationRateHash : undefined
    if (audience === "guest" && !observationRateHash) return
    const id = freeAutoLimitId({ audience, subjectHash, windowStart: window.start })
    const rateKey = observationRateHash ? `rate:${freeAutoObservationRateId(observationRateHash, result.now)}` : null
    if (settledObservations.has(id) || (rateKey && settledObservations.has(rateKey))) return
    const work = observationCapacity.run(() => recordFreeAutoLimit(database, { audience, subjectHash,
      ...(principal.kind === "member" ? { userId: principal.id, organizationId: principal.organizationId } : {}),
      observationRateHash, windowStart: window.start, now: result.now })).then((outcome) => {
      if (outcome === "recorded" || outcome === "exists") rememberObservation(id)
      else if (outcome === "capped" && rateKey) rememberObservation(rateKey)
    }, (error: unknown) => {
      if (!(error instanceof FreeAutoBusyError)) console.warn("[free-auto] limit behavior could not be recorded")
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, OBSERVATION_WAIT_MS); timer.unref?.() })])
    clearTimeout(timer)
  }

  return {
    family,
    async safetyPaused(principal: FreePrincipal) {
      const identifier = freePrincipalHash(principal)
      if (principal.kind === "member") {
        const [known] = await database.$primary.select({ identifier: SafetyMember.identifier }).from(SafetyMember)
          .where(eq(SafetyMember.identifier, identifier)).limit(1)
        if (!known) await database.insert(SafetyMember).values({ identifier, user_id: principal.id }).onDuplicateKeyUpdate({ set: { identifier } }).catch(() => undefined)
      }
      const [blocked] = await database.$primary.select({ key: SafetyCase.case_key }).from(SafetyCase)
        .where(and(eq(SafetyCase.identifier, identifier), eq(SafetyCase.state, "blocked"))).limit(1)
      if (blocked) return true
      const [entry] = await database.$primary.select({ id: Pause.identifier }).from(Pause)
        .where(and(eq(Pause.identifier, identifier), gt(Pause.expires_at, sql`current_timestamp(3)`))).limit(1)
      return Boolean(entry)
    },
    async consumeNonce(proof: { keyThumbprint: string; nonce: string; timestamp: number }): Promise<"accepted" | "replay" | "unavailable"> {
      const now = new Date()
      if (Math.abs(now.getTime() - proof.timestamp) > DESKTOP_FREE_PROOF_CLOCK_SKEW_MS) return "unavailable"
      return capacity.run(async () => {
        await database.delete(Nonce).where(lte(Nonce.expires_at, now)).limit(1000).catch(() => undefined)
        try {
          await database.insert(Nonce).values({ id: stableId(["nonce", proof.keyThumbprint, proof.nonce.toLowerCase()]),
            expires_at: new Date(proof.timestamp + DESKTOP_FREE_PROOF_CLOCK_SKEW_MS + 1000) })
        } catch (error) {
          if (isDuplicate(error)) return "replay"
          throw error
        }
        return "accepted"
      })
    },
    async consumeSession(installationHash: string): Promise<void> {
      if (family !== "anonymous") throw new Error("Guest sessions only")
      const now = new Date()
      await capacity.run(() => database.transaction(async (tx) => { await identityActivity(tx, { kind: "installation", id: installationHash }, now) }))
    },
    async read(principal: FreePrincipal, desktopHash?: string): Promise<Pick<DesktopFreeAccessStatus, "state" | "code" | "allowance">> {
      if (!owns(principal)) return { state: "unavailable", code: "free_principal_rejected", allowance: null }
      const result = await capacity.run(() => database.transaction(async (tx) => {
        if (!await memberFreePrincipalAllowed(principal, tx)) return null
        const result = await check(tx, principal, new Date())
        if (!result.code && principal.kind === "member") {
          result.code = await memberSharedLimit(tx, principal, config, maximumCompletionCost(config, 1) ?? 1, result.now, { desktopHash })
        }
        return result
      }))
      if (!result) return { state: "unavailable", code: "free_principal_rejected", allowance: null }
      await observeLimit(principal, result)
      const { allowance, code } = result
      if (code === "free_founder_budget_exhausted" || code === "free_desktop_budget_exhausted") return { state: "exhausted", code, allowance: null }
      if (code === "anonymous_limit_exceeded" || code === "free_org_budget_exhausted" || code === "free_platform_budget_exhausted") return { state: "exhausted", code, allowance }
      if (code) return { state: "unavailable", code, allowance }
      return { state: "ready", code: null, allowance }
    },
    async admit(principal: FreePrincipal, requestId: string, choices: number, desktopHash?: string): Promise<FreeAdmission> {
      if (!owns(principal)) return { ok: false, code: "free_principal_rejected" }
      if (principal.kind === "member") {
        const cost = maximumCompletionCost(config, choices)
        if (cost === null) return { ok: false, code: "free_request_outside_budget" }
        const admission = await capacity.run(() => database.transaction(async (tx): Promise<FreeAdmission> => {
          const code = await reserveMemberBudget(tx, principal, config, requestId, cost, { desktopHash })
          if (code) return { ok: false, code }
          if (!await memberFreePrincipalAllowed(principal, tx)) throw new Error("Member eligibility changed")
          return { ok: true, windows: [], reserved: true }
        }))
        if (!admission.ok) await observeLimit(principal, { personalLimit: null, code: admission.code, now: new Date() })
        return admission
      }
      const result = await capacity.run(() => database.transaction(async (tx) => {
        if (!await memberFreePrincipalAllowed(principal, tx)) return null
        return check(tx, principal, new Date())
      }))
      if (!result) return { ok: false, code: "free_principal_rejected" }
      await observeLimit(principal, result)
      return result.code ? { ok: false, code: result.code } : { ok: true, windows: result.windows }
    },
    async charge(input: { requestId: string; principal: FreePrincipal; windows: FreeWindow[]; receipt: FreeUsageReceipt | null; reserved?: boolean; release?: boolean }) {
      const receipt = validFreeReceipt(input.receipt) ? input.receipt : null
      const amount = receipt?.amount ?? config.unreportedUsageAmount
      const { principal } = input
      return database.transaction(async (tx) => {
        if (input.reserved && principal.kind === "member") {
          await settleMemberBudget(tx, principal, config, input.requestId, receipt, input.release === true)
          return true
        }
        const usage = family === "member" ? MemberUsage : GuestUsage
        const [existing] = await tx.select({ id: usage.request_id }).from(usage).where(or(eq(usage.request_id, input.requestId),
          receipt ? eq(usage.completion_id, receipt.eventId) : undefined)).limit(1)
        if (existing) return false
        const row = { request_id: input.requestId, completion_id: receipt?.eventId ?? null, principal_hash: freePrincipalHash(principal),
          model_id: INFERENCE_FREE_MODEL_ID, amount, input_tokens: receipt?.inputTokens ?? null,
          cached_input_tokens: receipt?.cachedInputTokens ?? null, output_tokens: receipt?.outputTokens ?? null, estimated: !receipt }
        try {
          if (principal.kind === "member") await tx.insert(MemberUsage).values({ ...row, organization_id: principal.organizationId,
            org_membership_id: principal.memberId, inference_key_id: principal.inferenceKeyId })
          else await tx.insert(GuestUsage).values(row)
        } catch (error) {
          if (isDuplicate(error)) return false
          throw error
        }
        for (const window of input.windows) await addUsage(tx, window, amount)
        return true
      })
    },
  }
}
export type FreeAllowanceStore = ReturnType<typeof createFreeAllowanceStore>
