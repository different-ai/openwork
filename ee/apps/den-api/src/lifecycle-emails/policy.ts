import { createHmac, timingSafeEqual } from "node:crypto"

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export const LIFECYCLE_EMAIL_KINDS = {
  claimReminder: "claim_reminder",
  teamNudge: "team_nudge",
  sandboxTrialEnded: "sandbox_trial_ended",
  onboardingFirstTask: "onboarding_first_task",
  onboardingConnect: "onboarding_connect",
  onboardingUpgrade: "onboarding_upgrade",
  autoAllowanceWarning: "auto_allowance_warning",
  gatewayLimitWarning: "gateway_limit_warning",
  usageSpike: "usage_spike",
  habitNudge: "habit_nudge",
  featureRecap: "feature_recap",
  unsubscribe: "unsubscribe",
} as const

/**
 * What a person can opt out of on its own. "onboarding" is getting-started
 * tips, "usage_alerts" is limit and spend warnings, "product_updates" is
 * announcements such as a feature leaving beta.
 */
export const LIFECYCLE_EMAIL_TOPICS = ["onboarding", "usage_alerts", "product_updates"] as const
export type LifecycleEmailTopic = (typeof LIFECYCLE_EMAIL_TOPICS)[number]

export function isLifecycleEmailTopic(value: unknown): value is LifecycleEmailTopic {
  return typeof value === "string" && (LIFECYCLE_EMAIL_TOPICS as readonly string[]).includes(value)
}

/** Ledger kind of an opt-out: "unsubscribe" for everything, "unsubscribe:<topic>" for one topic. */
export function unsubscribeKindFor(topic?: LifecycleEmailTopic): string {
  return topic ? `${LIFECYCLE_EMAIL_KINDS.unsubscribe}:${topic}` : LIFECYCLE_EMAIL_KINDS.unsubscribe
}

/** One person gets at most one lifecycle email in this window, across every campaign. */
export const LIFECYCLE_FREQUENCY_CAP_MS = 2 * DAY_MS

/** How long after sign-up a person counts as onboarding. Behavioral nudges wait until it is over. */
export const ONBOARDING_WINDOW_MS = 14 * DAY_MS

export function isOnboarding(input: { userCreatedAt: Date; now: Date }): boolean {
  return input.now.getTime() - input.userCreatedAt.getTime() < ONBOARDING_WINDOW_MS
}

export const CLAIM_REMINDER_MIN_AGE_MS = 20 * HOUR_MS
export const CLAIM_REMINDER_MIN_REMAINING_MS = 3 * HOUR_MS

export const TEAM_NUDGE_MIN_AGE_MS = 2 * DAY_MS
export const TEAM_NUDGE_MAX_AGE_MS = 14 * DAY_MS

export const SANDBOX_TRIAL_ENDED_MAX_AGE_MS = DAY_MS

export function isSandboxTrialEndedEmailDue(input: { expiresAt: Date; closedAt: Date | null; now: Date }): boolean {
  if (!input.closedAt || input.closedAt.getTime() < input.expiresAt.getTime()) return false
  const age = input.now.getTime() - input.closedAt.getTime()
  return age >= 0 && age <= SANDBOX_TRIAL_ENDED_MAX_AGE_MS
}

export function sandboxTrialEndedSubjectKey(input: { sandboxId: string; closedAt: Date; userId: string }): string {
  return `${input.sandboxId}:${input.closedAt.getTime()}:${input.userId}`
}

export function isClaimReminderDue(input: { createdAt: Date; expiresAt: Date; now: Date }): boolean {
  const age = input.now.getTime() - input.createdAt.getTime()
  const remaining = input.expiresAt.getTime() - input.now.getTime()
  return age >= CLAIM_REMINDER_MIN_AGE_MS && remaining >= CLAIM_REMINDER_MIN_REMAINING_MS
}

export function isTeamNudgeDue(input: {
  organizationCreatedAt: Date
  now: Date
  activeMemberCount: number
  invitationCount: number
}): boolean {
  const age = input.now.getTime() - input.organizationCreatedAt.getTime()
  return (
    age >= TEAM_NUDGE_MIN_AGE_MS
    && age <= TEAM_NUDGE_MAX_AGE_MS
    && input.activeMemberCount === 1
    && input.invitationCount === 0
  )
}

export function normalizeEmailAddress(email: string): string {
  return email.trim().toLowerCase()
}

function unsubscribeMac(email: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(`openwork-lifecycle-unsubscribe:${normalizeEmailAddress(email)}`).digest()
}

export function signUnsubscribeToken(email: string, secret: string): string {
  return unsubscribeMac(email, secret).toString("base64url")
}

export function verifyUnsubscribeToken(email: string, token: string, secret: string): boolean {
  const expected = unsubscribeMac(email, secret)
  let provided: Buffer
  try {
    provided = Buffer.from(token, "base64url")
  } catch {
    return false
  }
  return provided.length === expected.length && timingSafeEqual(new Uint8Array(provided), new Uint8Array(expected))
}

export function formatExpiryLabel(date: Date): string {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(date)
  const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(date)
  return `${day} at ${time} UTC`
}
